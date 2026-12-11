import {FuturesEngine,encode,decode,fixed,SCALE} from './futures-engine.js';
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(JSON.stringify(b)).digest('hex');
const number=n=>Number(n)/1e8;
export class FuturesService{
 constructor({pool,quote,store,initialBalances,spotAvailable,onCache,onInvalidate,waitLegacy=async()=>{},readOnly=false}){
  this.pool=pool;this.waitLegacy=waitLegacy;this.store=store;this.initialBalances=initialBalances;this.spotAvailable=spotAvailable||((id)=>Number(this.store.findUserById(id)?.balances?.USDT)||0);this.onCache=onCache||(()=>{});this.onInvalidate=onInvalidate||(()=>{});this.readOnly=readOnly;this.tail=Promise.resolve();this.locked=false;this.mirroring=false;this.core=new FuturesEngine({quote,persist:async()=>{}});
 }
 queue(fn){const work=this.tail.then(fn);this.tail=work.catch(()=>{});return work;}
 async init(){
  if(this.readOnly)throw Error('read_only_instance');
  await this.pool.query('CREATE TABLE IF NOT EXISTS apex_futures_accounts (user_id VARCHAR(80) PRIMARY KEY,revision BIGINT NOT NULL,state LONGTEXT NOT NULL,updated_at BIGINT NOT NULL) ENGINE=InnoDB');
  await this.pool.query('CREATE TABLE IF NOT EXISTS apex_futures_events (event_id VARCHAR(80) PRIMARY KEY,user_id VARCHAR(80) NOT NULL,kind VARCHAR(40) NOT NULL,payload LONGTEXT NOT NULL,created_at BIGINT NOT NULL, INDEX futures_events_user (user_id,created_at)) ENGINE=InnoDB');
  await this.pool.query('CREATE TABLE IF NOT EXISTS apex_futures_requests (user_id VARCHAR(80) NOT NULL,request_key VARCHAR(80) NOT NULL,request_hash CHAR(64) NOT NULL,revision BIGINT NOT NULL,created_at BIGINT NOT NULL,PRIMARY KEY(user_id,request_key)) ENGINE=InnoDB');
  const [rows]=await this.pool.query('SELECT user_id,state FROM apex_futures_accounts');
  for(const row of rows){const u=decode(row.state);this.core.validate(u);this.onCache(String(row.user_id),this.core.snapshot(u));}
 }
 snapshotWrite(fn){return this.queue(fn);}
 async run(id,body=null){return this.queue(async()=>{
  if(this.failed)throw Error('storage_reconciliation_required');if(this.readOnly)throw Error('read_only_instance');id=String(id);const mutating=!!body;
  if(body&&(!/^[a-zA-Z0-9-]{16,80}$/.test(String(body.key||''))))throw Error('idempotency_key_required');
  const su=this.store.findUserById(id);if(!su)throw Error('account_not_found');
  this.locked=true;let conn,committed=false,nextSpot=null,result,u,spotDocument=null,initialRevision=null,confirmedOutcome='unknown';
  try{
   if(body?.action==='transfer')await this.waitLegacy();
   conn=await this.pool.getConnection();await conn.beginTransaction();
   const [rows]=await conn.query('SELECT state FROM apex_futures_accounts WHERE user_id=? FOR UPDATE',[id]);
   u=rows.length?decode(rows[0].state):this.core.initial();this.core.validate(u);initialRevision=u.revision;
   if(!rows.length){const seed=this.initialBalances(id)||{};u.cash=fixed(String(seed.USDT||0));u.spot=0n;}
   const previousEvents=new Set(u.history.map(h=>h.id));
   if(body){
    const [requests]=await conn.query('SELECT request_hash FROM apex_futures_requests WHERE user_id=? AND request_key=?',[id,body.key]);
    if(requests.length){if(requests[0].request_hash!==hash(body))throw Error('idempotency_conflict');const quotes=await this.core.prices(this.core.symbols(u));result={...this.core.snapshot(u,quotes),replayed:true};}
    else{
     // Spot is the EXISTING platform wallet, not a separately funded demo wallet.
     if(body.action==='transfer'){
      const [savedSpot]=await conn.query('SELECT v FROM kv_store WHERE k=? FOR UPDATE',['apex-data.json']);
      if(!savedSpot.length)throw Error('spot_storage_unavailable');
      spotDocument=JSON.parse(savedSpot[0].v);const dbUser=spotDocument.users.find(x=>String(x.id)===id);
      if(!dbUser||JSON.stringify(Object.entries(dbUser.balances||{}).sort(([a],[b])=>a.localeCompare(b)))!==JSON.stringify(Object.entries(su.balances||{}).sort(([a],[b])=>a.localeCompare(b))))throw Error('spot_reconciliation_required');
      if(body.direction==='to_futures'&&Number(body.amount)>this.spotAvailable(id)+1e-8)throw Error('spot_reserved');
      const spot=Number((su.balances||{}).USDT)||0;if(!Number.isFinite(spot)||spot<0)throw Error('invalid_spot_balance');u.spot=fixed(spot.toFixed(8));
     }
     this.core.users={[id]:u};
     const data=await this.core.operation(id,body);u=this.core.users[id];result=data;
     if(body.action==='transfer')nextSpot=number(u.spot);
     await conn.query('INSERT INTO apex_futures_requests (user_id,request_key,request_hash,revision,created_at) VALUES (?,?,?,?,?)',[id,body.key,hash(body),u.revision,Date.now()]);
    }
   }else{
    this.core.users={[id]:u};result=await this.core.state(id);u=this.core.users[id];
   }
   for(const event of u.history){if(!previousEvents.has(event.id))await conn.query('INSERT INTO apex_futures_events (event_id,user_id,kind,payload,created_at) VALUES (?,?,?,?,?)',[event.id,id,event.type,encode(event),event.t]);}
   await conn.query('INSERT INTO apex_futures_accounts (user_id,revision,state,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE revision=VALUES(revision),state=VALUES(state),updated_at=VALUES(updated_at)',[id,u.revision,encode(u),Date.now()]);
   if(nextSpot!==null){
    // Atomic DB commit of spot snapshot and futures state. The JSON store is an in-process mirror.
    const data=spotDocument;if(!data)throw Error('spot_storage_unavailable');const target=data.users.find(x=>String(x.id)===id);if(!target)throw Error('account_not_found');target.balances={...(target.balances||{}),USDT:nextSpot};
    const event=u.history.find(h=>!previousEvents.has(h.id)&&h.type==='transfer');
    target.transactions=Array.isArray(target.transactions)?target.transactions:[];
    if(event&&!target.transactions.some(t=>t.id===event.id))target.transactions.push({id:event.id,type:'transfer_internal',amount:number(event.credit),currency:'USDT',direction:body.direction==='to_futures'?'spot_to_futures':'futures_to_spot',from:body.direction==='to_futures'?'spot':'futures',to:body.direction==='to_futures'?'futures':'spot',at:Date.now(),note:'تحويل داخلي إلى محفظة العقود'});
    await conn.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)',['apex-data.json',JSON.stringify(data),Date.now()]);
    result.platformSpotBalances=target.balances;result.transactions=target.transactions;
   }
   await conn.commit();committed=true;confirmedOutcome='committed';
   if(nextSpot!==null){
    su.balances={...(su.balances||{}),USDT:nextSpot};su.transactions=result.transactions;
    this.mirroring=true;try{this.store._save();}catch(e){console.warn('[futures-spot-mirror]',e.message);}finally{this.mirroring=false;}
   }
   this.onCache(id,result);if(mutating||u.revision!==initialRevision)this.onInvalidate(id);return this.public(result,su);
  }catch(e){
   if(conn&&!committed){try{await conn.rollback();}catch(_){}
    // A lost COMMIT acknowledgement is not a proof of rollback. Reconcile from DB before releasing writes.
    try{
     if(body){const [confirmed]=await this.pool.query('SELECT request_hash FROM apex_futures_requests WHERE user_id=? AND request_key=?',[id,body.key]);confirmedOutcome=confirmed.length?'committed':'rejected';}
     const [rows]=await this.pool.query('SELECT state FROM apex_futures_accounts WHERE user_id=?',[id]);
     if(rows.length){const saved=decode(rows[0].state);this.core.validate(saved);this.onCache(id,this.core.snapshot(saved));}
     if(body?.action==='transfer'){
      const [requests]=await this.pool.query('SELECT request_hash FROM apex_futures_requests WHERE user_id=? AND request_key=?',[id,body.key]);
      if(requests.length&&requests[0].request_hash===hash(body)){
       const [saved]=await this.pool.query('SELECT v FROM kv_store WHERE k=?',['apex-data.json']);
       const record=saved.length?JSON.parse(saved[0].v).users.find(x=>String(x.id)===id):null;
       if(!record)throw Error('spot_reconciliation_failed');su.balances=record.balances;su.transactions=record.transactions;
       try{this.store._save();}catch(_){}
      }
     }
    }catch(_){this.failed=true;confirmedOutcome='unknown';}
   }
   e.outcome=confirmedOutcome;throw e;
  }finally{if(conn)conn.release();this.locked=!!this.failed;}
 });}
 public(result,su){const out={...result,spot:Number((su.balances||{}).USDT)||0,spotAvailable:Math.max(0,Number(this.spotAvailable(String(su.id)))||0),platformSpotBalances:{...(su.balances||{})},accountId:String(su.id),mode:'platform'};return out;}
 state(id){if(this.failed)return Promise.reject(Error('storage_reconciliation_required'));return this.ready?this.ready.then(()=>this.run(id)):this.run(id);}
 operation(id,b){if(this.failed)return Promise.reject(Error('storage_reconciliation_required'));return this.run(id,b);}
 async requestStatus(id,key){if(!/^[a-zA-Z0-9-]{16,80}$/.test(key))throw Error('idempotency_key_required');return this.queue(async()=>{const [rows]=await this.pool.query('SELECT revision FROM apex_futures_requests WHERE user_id=? AND request_key=?',[String(id),key]);return {ok:true,status:rows.length?'committed':'not_found',revision:rows.length?Number(rows[0].revision):null};});}
 async tick(){if(this.failed||this.readOnly)return;const [rows]=await this.pool.query('SELECT user_id FROM apex_futures_accounts');for(const row of rows){try{await this.state(row.user_id);}catch(e){console.warn('[futures-monitor]',e.message);}}}
 async events(id){const [rows]=await this.pool.query('SELECT payload FROM apex_futures_events WHERE user_id=? ORDER BY created_at DESC LIMIT 200',[String(id)]);return rows.map(r=>JSON.parse(r.payload));}
}

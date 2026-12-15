import {FuturesEngine,encode,decode,fixed,SCALE} from './futures-engine.js';
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(JSON.stringify(b)).digest('hex');
const number=n=>Number(n)/1e8;
export class FuturesService{
 constructor({pool,quote,store,initialBalances,spotAvailable,onCache,onInvalidate,onSnapshotPersisted,waitLegacy,readOnly=false}){
  this.stateFlights=new Map();this.writeGeneration=0;this.accounts=new Map();this.active=new Set();this.lastResults=new Map();this.historyCache=new Map();this.reconcileFlight=null;this.ticking=false;
  this.onSnapshotPersisted=onSnapshotPersisted||(()=>{});this.waitLegacy=waitLegacy|| (async()=>{});
  this.metrics={readCacheHits:0,unchangedReads:0,settlementTransactions:0,mutations:0,reconciliations:0};
  this.pool=pool;this.store=store;this.initialBalances=initialBalances;this.spotAvailable=spotAvailable||((id)=>Number(this.store.findUserById(id)?.balances?.USDT)||0);this.onCache=onCache||(()=>{});this.onInvalidate=onInvalidate||(()=>{});this.readOnly=readOnly;this.tail=Promise.resolve();this.locked=false;this.mirroring=false;this.core=new FuturesEngine({quote,persist:async()=>{}});
 }
 queue(fn){const work=this.tail.then(fn);this.tail=work.catch(()=>{});return work;}
 async init(){
  if(this.readOnly)throw Error('read_only_instance');
  await this.pool.query('CREATE TABLE IF NOT EXISTS apex_futures_accounts (user_id VARCHAR(80) PRIMARY KEY,revision BIGINT NOT NULL,state LONGTEXT NOT NULL,updated_at BIGINT NOT NULL) ENGINE=InnoDB');
  await this.pool.query('CREATE TABLE IF NOT EXISTS apex_futures_events (event_id VARCHAR(80) PRIMARY KEY,user_id VARCHAR(80) NOT NULL,kind VARCHAR(40) NOT NULL,payload LONGTEXT NOT NULL,created_at BIGINT NOT NULL, INDEX futures_events_user (user_id,created_at)) ENGINE=InnoDB');
  await this.pool.query('CREATE TABLE IF NOT EXISTS apex_futures_requests (user_id VARCHAR(80) NOT NULL,request_key VARCHAR(80) NOT NULL,request_hash CHAR(64) NOT NULL,revision BIGINT NOT NULL,created_at BIGINT NOT NULL,PRIMARY KEY(user_id,request_key)) ENGINE=InnoDB');
  const [rows]=await this.pool.query('SELECT user_id,state FROM apex_futures_accounts');
  for(const row of rows){const u=decode(row.state);this.core.validate(u);this.remember(String(row.user_id),u,this.core.snapshot(u));}
 }
 remember(id,u,result){this.accounts.set(String(id),decode(encode(u)));if(u.positions.length||u.orders.length)this.active.add(String(id));else this.active.delete(String(id));this.lastResults.set(String(id),result);this.onCache(String(id),result);}
 stats(){return {...this.metrics,cachedAccounts:this.accounts.size,activeAccounts:this.active.size};}
 hasActive(){return this.active.size>0;}
 activeSymbols(){return [...new Set([...this.active].flatMap(id=>this.core.symbols(this.accounts.get(id)).map(x=>x.sym)))];}
 snapshotWrite(fn){this.writeGeneration++;return this.queue(fn);}
 async reconcile(){if(this.failed||this.readOnly)return;if(this.reconcileFlight)return this.reconcileFlight;
  this.writeGeneration++;this.reconcileFlight=this.queue(async()=>{this.metrics.reconciliations++;const [rows]=await this.pool.query('SELECT user_id,revision FROM apex_futures_accounts');const found=new Set();
   for(const r of rows){const id=String(r.user_id);found.add(id);const cached=this.accounts.get(id);if(!cached||Number(cached.revision)!==Number(r.revision)){const [full]=await this.pool.query('SELECT state FROM apex_futures_accounts WHERE user_id=?',[id]);if(full.length){const u=decode(full[0].state);this.core.validate(u);this.remember(id,u,this.core.snapshot(u));this.historyCache.delete(id);this.onInvalidate(id);}}}
   for(const id of this.accounts.keys())if(!found.has(id)){this.accounts.delete(id);this.active.delete(id);this.lastResults.delete(id);this.historyCache.delete(id);}
  }).catch(e=>{this.failed=true;this.locked=true;throw e;}).finally(()=>this.reconcileFlight=null);return this.reconcileFlight;
 }
 async run(id,body=null){return this.queue(async()=>{
  if(this.failed)throw Error('storage_reconciliation_required');if(this.readOnly)throw Error('read_only_instance');id=String(id);const mutating=!!body;
  if(body&&(!/^[a-zA-Z0-9-]{16,80}$/.test(String(body.key||''))))throw Error('idempotency_key_required');
  const su=this.store.findUserById(id);if(!su)throw Error('account_not_found');
  // Read-only marks come from an authoritative startup/revision cache, not a transaction.
  if(!mutating){let cached=this.accounts.get(id);if(!cached){cached=this.core.initial();const seed=this.initialBalances(id)||{};cached.cash=fixed(String(seed.USDT||0));this.remember(id,cached,this.core.snapshot(cached));}
   const trial=decode(encode(cached)),quotes=await this.core.prices(this.core.symbols(trial));
   if(!this.core.process(trial,quotes)){this.metrics.readCacheHits++;this.metrics.unchangedReads++;const result=this.core.snapshot(cached,quotes);this.lastResults.set(id,result);return this.public(result,su);}
   this.metrics.settlementTransactions++;
  }else this.metrics.mutations++;
  await this.waitLegacy();
  this.locked=true;let conn,committed=false,commitAttempted=false,nextSpot=null,result,u,platformSnapshot=null;
  try{
   conn=await this.pool.getConnection();await conn.beginTransaction();
   const [rows]=await conn.query('SELECT state FROM apex_futures_accounts WHERE user_id=? FOR UPDATE',[id]);
   u=rows.length?decode(rows[0].state):this.core.initial();this.core.validate(u);
   if(!rows.length){const seed=this.initialBalances(id)||{};u.cash=fixed(String(seed.USDT||0));u.spot=0n;}
   const beforeState=encode(u);const previousEvents=new Set(u.history.map(h=>h.id));
   if(body){
    const [requests]=await conn.query('SELECT request_hash FROM apex_futures_requests WHERE user_id=? AND request_key=?',[id,body.key]);
    if(requests.length){if(requests[0].request_hash!==hash(body))throw Error('idempotency_conflict');const quotes=await this.core.prices(this.core.symbols(u));result={...this.core.snapshot(u,quotes),replayed:true};}
    else{
     // Spot is the EXISTING platform wallet, not a separately funded demo wallet.
     if(body.action==='transfer'){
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
   const pendingEvents=new Set(previousEvents);for(const event of u.history){if(pendingEvents.has(event.id))continue;await conn.query('INSERT INTO apex_futures_events (event_id,user_id,kind,payload,created_at) VALUES (?,?,?,?,?)',[event.id,id,event.type,encode(event),event.t]);pendingEvents.add(event.id);}
   if(!rows.length||encode(u)!==beforeState)await conn.query('INSERT INTO apex_futures_accounts (user_id,revision,state,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE revision=VALUES(revision),state=VALUES(state),updated_at=VALUES(updated_at)',[id,u.revision,encode(u),Date.now()]);
   if(nextSpot!==null){
    // Atomic DB commit of spot snapshot and futures state. The JSON store is an in-process mirror.
    const data=JSON.parse(JSON.stringify(this.store.db));const target=data.users.find(x=>String(x.id)===id);if(!target)throw Error('account_not_found');target.balances={...(target.balances||{}),USDT:nextSpot};
    const event=u.history.find(h=>!previousEvents.has(h.id)&&h.type==='transfer');
    target.transactions=Array.isArray(target.transactions)?target.transactions:[];
    if(event&&!target.transactions.some(t=>t.id===event.id))target.transactions.push({id:event.id,type:'transfer_internal',amount:number(event.credit),currency:'USDT',direction:body.direction==='to_futures'?'spot_to_futures':'futures_to_spot',from:body.direction==='to_futures'?'spot':'futures',to:body.direction==='to_futures'?'futures':'spot',at:Date.now(),note:'تحويل داخلي إلى محفظة العقود'});
    platformSnapshot=JSON.stringify(data);
    await conn.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)',['apex-data.json',platformSnapshot,Date.now()]);
    result.platformSpotBalances=target.balances;result.transactions=target.transactions;
   }
   commitAttempted=true;await conn.commit();committed=true;
   if(nextSpot!==null){
    su.balances={...(su.balances||{}),USDT:nextSpot};su.transactions=result.transactions;
    this.mirroring=true;try{this.store._save();}catch(e){console.warn('[futures-spot-mirror]',e.message);}finally{this.mirroring=false;}
   }
   this.remember(id,u,result);if(platformSnapshot!==null)this.onSnapshotPersisted(platformSnapshot);
   if(encode(u)!==beforeState||nextSpot!==null){this.historyCache.delete(id);this.onInvalidate(id);}return this.public(result,su);
  }catch(e){
   if(conn&&!committed){try{await conn.rollback();}catch(_){}
    // A lost COMMIT acknowledgement is not a proof of rollback. Reconcile from DB before releasing writes.
    try{
     const [rows]=await this.pool.query('SELECT state FROM apex_futures_accounts WHERE user_id=?',[id]);
     if(rows.length){const saved=decode(rows[0].state);this.core.validate(saved);this.remember(id,saved,this.core.snapshot(saved));}
     if(body?.action==='transfer'){
      const [requests]=await this.pool.query('SELECT request_hash FROM apex_futures_requests WHERE user_id=? AND request_key=?',[id,body.key]);
      if(requests.length&&requests[0].request_hash===hash(body)){
       const [saved]=await this.pool.query('SELECT v FROM kv_store WHERE k=?',['apex-data.json']);
       const record=saved.length?JSON.parse(saved[0].v).users.find(x=>String(x.id)===id):null;
       if(!record)throw Error('spot_reconciliation_failed');su.balances=record.balances;su.transactions=record.transactions;
       this.onSnapshotPersisted(saved[0].v);try{this.store._save();}catch(_){}
      }
     }
    }catch(_){this.failed=true;}
    if(commitAttempted){e.outcome='unknown';this.failed=true;}
   }
   throw e;
  }finally{if(conn)conn.release();this.locked=!!this.failed;}
 });}
 public(result,su){const out={...result,spot:Number((su.balances||{}).USDT)||0,platformSpotBalances:{...(su.balances||{})},accountId:String(su.id),mode:'platform'};return out;}
 state(id){if(this.failed)return Promise.reject(Error('storage_reconciliation_required'));id=String(id);const key=id+'|'+this.writeGeneration;if(this.stateFlights.has(key))return this.stateFlights.get(key);const work=this.ready?this.ready.then(()=>this.run(id)):this.run(id);this.stateFlights.set(key,work);const clear=()=>{if(this.stateFlights.get(key)===work)this.stateFlights.delete(key);};work.then(clear,clear);return work;}
 operation(id,b){this.writeGeneration++;if(this.failed)return Promise.reject(Error('storage_reconciliation_required'));return this.run(id,b);}
 async tick(){if(this.failed||this.readOnly||!this.hasActive()||this.ticking)return;this.ticking=true;try{for(const id of [...this.active]){try{await this.state(id);}catch(e){console.warn('[futures-monitor]',e.message);if(this.failed)break;}}}finally{this.ticking=false;}}
 async requestStatus(id,key){if(!/^[a-zA-Z0-9-]{16,80}$/.test(key))throw Error('idempotency_key_required');const [rows]=await this.pool.query('SELECT request_hash,revision,created_at FROM apex_futures_requests WHERE user_id=? AND request_key=?',[String(id),key]);return rows.length?{ok:true,status:'committed',key,revision:Number(rows[0].revision),createdAt:Number(rows[0].created_at)}:{ok:true,status:'not_found',key};}
 async eventsPage(id,{limit=50,beforeAt,beforeId}={}){if(!Number.isInteger(limit)||limit<1||limit>200)throw Error('bad_history_cursor');const cursor=beforeAt!==undefined||beforeId!==undefined;if(cursor&&(!Number.isSafeInteger(beforeAt)||beforeAt<0||typeof beforeId!=='string'||!/^[-a-zA-Z0-9]{1,80}$/.test(beforeId)))throw Error('bad_history_cursor');
  const args=[String(id)],where=cursor?' AND (created_at < ? OR (created_at = ? AND event_id < ?))':'';if(cursor)args.push(beforeAt,beforeAt,beforeId);args.push(limit+1);
  const [rows]=await this.pool.query('SELECT event_id,created_at,payload FROM apex_futures_events WHERE user_id=?'+where+' ORDER BY created_at DESC,event_id DESC LIMIT ?',args);const hasMore=rows.length>limit,items=rows.slice(0,limit),last=items.at(-1);return {ok:true,items:items.map(r=>JSON.parse(r.payload)),hasMore,nextCursor:hasMore&&last?{beforeAt:Number(last.created_at),beforeId:last.event_id}:null};
 }
 async events(id){const hit=this.historyCache.get(String(id));if(hit&&Date.now()-hit.at<15000)return structuredClone(hit.items);const [rows]=await this.pool.query('SELECT payload FROM apex_futures_events WHERE user_id=? ORDER BY created_at DESC LIMIT 200',[String(id)]);const items=rows.map(r=>JSON.parse(r.payload));this.historyCache.set(String(id),{at:Date.now(),items});return structuredClone(items);}
}

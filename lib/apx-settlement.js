// Server-authoritative APX settlement via the existing authenticated order engine.
// Does NOT reopen /api/apx/trade, /api/wallet/apply, or any containment gate.
import { createHash } from 'node:crypto';
const SCALE=100000000n;
function units(value){if(typeof value==='number'){if(!Number.isFinite(value)||value<0||value>1e12)throw Error('invalid_amount');value=value.toFixed(8);}if(typeof value!=='string'||!/^\d{1,13}(\.\d{1,8})?$/.test(value))throw Error('invalid_amount');const[a,b='']=value.split('.');return BigInt(a)*SCALE+BigInt(b.padEnd(8,'0'));}
function decimal(n){return (n/SCALE)+'.'+(n%SCALE).toString().padStart(8,'0');}
function signed(n){return n<0n?'-'+decimal(-n):decimal(n);}
const number=n=>Number(decimal(n));
const financial=data=>JSON.stringify((data.users||[]).map(u=>[String(u.id),u.balances||{},u.transactions||[]]));
export class ApxSettlement {
 constructor({pool,store,queue,ready,waitLegacy,market,locked,validOrder,mirror,onFailure,feeRate}){Object.assign(this,{pool,store,queue,ready,waitLegacy,market,locked,validOrder,mirror,onFailure,feeRate});}
 async execute(user,body,{limitPrice=null}={}){
  const id=String(user.id),key=body.requestKey;
  if(typeof key!=='string'||!/^[-a-zA-Z0-9]{20,80}$/.test(key))throw Error('idempotency_key_required');
  if(!['buy','sell'].includes(body.side))throw Error('bad_side');
  const qty=units(body.qty);if(qty<=0n)throw Error('bad_qty');
  const intent={sym:'APXUSDT',side:body.side,qty:decimal(qty),limitPrice};
  const hash=createHash('sha256').update(JSON.stringify(intent)).digest('hex');
  await this.ready();
  return this.queue(async()=>{
   await this.waitLegacy();if(body.orderId&&!this.validOrder(body.orderId))throw Error('order_not_open');let conn,attempted=false,committed=false;
   try{
    conn=await this.pool.getConnection();await conn.beginTransaction();
    const [requests]=await conn.query('SELECT request_hash,status,result FROM apex_wallet_requests WHERE user_id=? AND request_key=? FOR UPDATE',[id,key]);
    if(requests[0]&&requests[0].request_hash!==hash)throw Error('idempotency_conflict');
    if(requests[0]?.status==='committed'){await conn.rollback();return {...JSON.parse(requests[0].result),replayed:true};}
    const [identity]=await conn.query('SELECT status,frozen FROM users WHERE id=? FOR UPDATE',[id]);
    if(!identity.length||identity[0].status==='banned'||Number(identity[0].frozen))throw Error('account_restricted');
    if(identity[0].status!=='approved')throw Error('account_not_approved');
    const quote=this.market();if(!quote||quote.enabled===false||!Number.isFinite(quote.price)||quote.price<=0||!quote.asOf||Date.now()-quote.asOf>30000)throw Error('price_unavailable');
    const price=units(limitPrice===null?quote.price:limitPrice);if(price<=0n)throw Error('price_unavailable');
    if(limitPrice!==null&&!(body.side==='buy'?quote.price<=limitPrice:quote.price>=limitPrice))throw Error('limit_not_reached');
    const value=(price*qty+SCALE/2n)/SCALE;if(value<=0n||value>1000000000000n*SCALE)throw Error('too_large');
    const rate=units(this.feeRate),fee=(value*rate+SCALE-1n)/SCALE;if(fee>=value)throw Error('amount_too_small');
    const [snap]=await conn.query('SELECT v FROM kv_store WHERE k=? FOR UPDATE',['apex-data.json']);
    if(!snap.length)throw Error('wallet_snapshot_missing');
    const data=JSON.parse(String(snap[0].v));if(financial(data)!==financial(this.store.db))throw Error('wallet_reconciliation_required');
    const account=data.users.find(x=>String(x.id)===id);if(!account)throw Error('account_not_found');
    const before={USDT:units(Number(account.balances?.USDT||0)),APX:units(Number(account.balances?.APX||0))};
    const spend=body.side==='buy'?'USDT':'APX',amount=body.side==='buy'?value+fee:qty;
    const reserved=units(Number(this.locked(id,spend,body.orderId)||0));
    if(before[spend]<amount+reserved)throw Error('insufficient_balance');
    const after=body.side==='buy'?{USDT:before.USDT-value-fee,APX:before.APX+qty}:{USDT:before.USDT+value-fee,APX:before.APX-qty};
    const at=Date.now();account.balances={...(account.balances||{}),USDT:number(after.USDT),APX:number(after.APX)};
    for(const currency of ['USDT','APX']){
     const [rows]=await conn.query('SELECT COALESCE(SUM(amount),0) AS balance FROM wx_ledger WHERE user_id=? AND currency=?',[id,currency]);
     const raw=String(rows[0]?.balance||'0'),sum=raw.startsWith('-')?-units(raw.slice(1).replace(/(\.\d{8})\d*$/,'$1')):units(raw.replace(/(\.\d{8})\d*$/,'$1'));
     const write=async(delta,kind)=>{if(delta!==0n)await conn.query('INSERT INTO wx_ledger (user_id,currency,amount,kind,ref,note,created_at) VALUES (?,?,?,?,?,?,?)',[id,currency,signed(delta),kind,key,'APX: '+body.side,at]);};
     await write(before[currency]-sum,'wallet_baseline');
     await write(currency==='USDT'?(body.side==='buy'?-value:value):(body.side==='buy'?qty:-qty),'apx_trade');
     if(currency==='USDT')await write(-fee,'spot_fee');
     await conn.query('INSERT INTO wx_balances (user_id,currency,balance,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE balance=VALUES(balance),updated_at=VALUES(updated_at)',[id,currency,decimal(after[currency]),at]);
     await conn.query('INSERT INTO wallets (user_id,currency,balance,locked_balance,updated_at) VALUES (?,?,?,?,NOW()) ON DUPLICATE KEY UPDATE balance=VALUES(balance),locked_balance=VALUES(locked_balance),updated_at=NOW()',[account.uid||id,currency,decimal(after[currency]),String(this.locked(id,currency,body.orderId)||0)]);
    }
    if(fee>0n)await conn.query('INSERT INTO apex_wallet_fee_totals (currency,amount,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE amount=amount+VALUES(amount),updated_at=VALUES(updated_at)',['USDT',decimal(fee),at]);
    const exec={price:number(price),qty:number(qty),val:number(value),fee:number(fee),side:body.side,base:'APX',quote:'USDT',at};
    const result={ok:true,requestKey:key,exec,balances:account.balances,locked:{USDT:Number(this.locked(id,'USDT',body.orderId)||0),APX:Number(this.locked(id,'APX',body.orderId)||0)},marketDataMode:'btc-linked-platform-pricing'};
    account.transactions=Array.isArray(account.transactions)?account.transactions:[];
    account.transactions.push({id:key,type:body.side==='buy'?'order_buy':'order_sell',amount:number(qty),currency:'APX',at,status:'completed',price:exec.price,fee:exec.fee,feeCurrency:'USDT',side:body.side,requestKey:key,counterparty:'APX/USDT',note:'تنفيذ APX @ '+exec.price+' USDT'});
    await conn.query('INSERT INTO apex_wallet_requests (user_id,request_key,request_hash,kind,status,payload,result,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',[id,key,hash,'apx_trade','committed',JSON.stringify(intent),JSON.stringify(result),at,at]);
    await conn.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)',['apex-data.json',JSON.stringify(data),at]);
    attempted=true;await conn.commit();committed=true;this.mirror(data);return result;
   }catch(e){if(conn&&!committed)try{await conn.rollback();}catch(_){}
    if(attempted&&!committed){this.onFailure();throw Error('operation_uncertain');}throw e;
   }finally{conn?.release();}
  });
 }
}

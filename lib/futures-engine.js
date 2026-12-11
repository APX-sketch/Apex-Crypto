// Platform development futures ledger. Authoritative prices and balances come from the server.
import {readFileSync,writeFileSync,renameSync,mkdirSync,existsSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
export const SCALE=100000000n;
export function fixed(v){if(typeof v!=='string'&&typeof v!=='number')throw Error('invalid_number');const s=String(v).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1');if(!/^\d{1,12}(\.\d{1,8})?$/.test(s))throw Error('invalid_number');const [a,b='']=s.split('.');return BigInt(a)*SCALE+BigInt(b.padEnd(8,'0'));}
const amount=x=>Number(x)/1e8,ceil=(a,b)=>(a+b-1n)/b,max=(a,b)=>a>b?a:b,min=(a,b)=>a<b?a:b;
const fee=n=>ceil(n*5n,10000n); // Platform configured taker fee: 0.05%.
const maintenance=n=>ceil(n*5n,1000n); // Flat maintenance 0.5%; not a tiered exchange liquidation model.
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const bigintKeys=new Set(['cash','spot','fees','margin','notional','qty','entry','limit','reserve','openFee','tp','sl','price','fee','pnl','credit','insurance']);
export function encode(x){return JSON.stringify(x,(_,v)=>typeof v==='bigint'?v.toString():v);}
export function decode(s){return JSON.parse(s,(k,v)=>bigintKeys.has(k)&&v!==null?BigInt(v):v);}
function clone(x){return decode(encode(x));}
function error(code){throw Error(code);}
export function validateOperation(b){
 if(!b||typeof b!=='object'||Array.isArray(b)||Object.getPrototypeOf(b)!==Object.prototype)error('bad_request');
 const fields={transfer:['direction','amount'],open:['sym','side','lev','margin','type','limit'],cancel:['id'],close:['id','bps'],close_all:[],leverage:['id','lev'],tpsl:['id','tp','sl']};
 if(typeof b.action!=='string'||!Object.hasOwn(fields,b.action))error('bad_action');
 const allowed=new Set(['action','key','revision',...fields[b.action]]);for(const k of Object.keys(b)){if(!allowed.has(k))error('unexpected_field');}
 if(typeof b.key!=='string'||!/^[-a-zA-Z0-9]{16,80}$/.test(b.key))error('idempotency_key_required');
 if(!Number.isSafeInteger(b.revision)||b.revision<0)error('state_conflict');
 if(['close','cancel','leverage','tpsl'].includes(b.action)&&(typeof b.id!=='string'||!/^[-a-zA-Z0-9]{1,80}$/.test(b.id)))error('bad_request');
 if(b.action==='transfer'&&(!['to_spot','to_futures'].includes(b.direction)||fixed(b.amount)<=0n))error('bad_amount');
 if(b.action==='open'){
  if(typeof b.sym!=='string'||!/^[A-Z0-9]{2,16}USDT$/.test(b.sym))error('unsupported_symbol');
  if(!['long','short'].includes(b.side)||!Number.isInteger(b.lev)||b.lev<1||b.lev>100||!['market','limit'].includes(b.type))error('bad_order');
  const m=fixed(b.margin);if(m<SCALE/100n||m>1000000n*SCALE)error('bad_margin');
  if(b.type==='limit'&&fixed(b.limit)<=0n)error('bad_limit');if(b.type==='market'&&Object.hasOwn(b,'limit'))error('unexpected_field');
 }
 if(b.action==='close'&&(!Number.isInteger(b.bps)||b.bps<1||b.bps>10000))error('bad_close_fraction');
 if(b.action==='leverage'&&(!Number.isInteger(b.lev)||b.lev<1||b.lev>100))error('bad_leverage');
 if(b.action==='tpsl'){for(const k of ['tp','sl'])if(b[k]!==null&&fixed(b[k])<=0n)error('bad_'+(k==='tp'?'take_profit':'stop_loss'));}
 return b;
}
export class FuturesEngine{
 constructor({file,quote,now=()=>Date.now(),persist}){this.file=file;this.quote=quote;this.now=now;this.users={};this.tail=Promise.resolve();this.persist=persist||((users)=>{mkdirSync(dirname(file),{recursive:true});const tmp=file+'.next';writeFileSync(tmp,encode({version:1,users}),{mode:0o600});renameSync(tmp,file);});if(file&&existsSync(file)){const saved=decode(readFileSync(file,'utf8'));if(saved.version!==1||!saved.users)throw Error('invalid_futures_ledger');this.users=saved.users;for(const u of Object.values(this.users))this.validate(u);}}
 queue(fn){const work=this.tail.then(fn);this.tail=work.catch(()=>{});return work;}
 initial(){return {cash:0n,spot:0n,fees:0n,positions:[],orders:[],history:[],keys:[],revision:0};}
 validate(u){if(typeof u.cash!=='bigint'||typeof u.spot!=='bigint'||u.cash<0n||u.spot<0n||u.fees<0n)error('invalid_futures_ledger');for(const p of u.positions){if(typeof p.margin!=='bigint'||typeof p.qty!=='bigint'||typeof p.entry!=='bigint'||typeof p.notional!=='bigint'||!Number.isInteger(p.lev)||p.lev<1||p.lev>100)error('invalid_futures_ledger');if(p.margin<=0n||p.qty<=0n||p.entry<=0n||!['long','short'].includes(p.side))error('invalid_futures_ledger');}for(const o of u.orders){if(o.margin<=0n||o.reserve!==o.margin+o.openFee)error('invalid_futures_ledger');}}
 async save(id,u){this.validate(u);const users={...this.users,[id]:u};await this.persist(users);this.users=users;}
 reference(p){return p.reference||(p.sym==='APXUSDT'?'apx_internal_mark':'binance_usdm_mark');}
 quoteFor(p,quotes){return quotes[this.reference(p)+'|'+p.sym];}
 async prices(symbols){const out={};const list=new Map(symbols.map(x=>{const d=typeof x==='string'?{sym:x}:x;return [(d.reference||'default')+'|'+d.sym,d];}));await Promise.all([...list].map(async([key,d])=>{try{const q=await this.quote(d.sym,d.reference);if(d.reference&&q.source!==d.reference)error('market_source_mismatch');const p=fixed(q.price);if(p<=0n||!Number.isFinite(q.at)||this.now()-q.at>5000||q.at>this.now()+1000)error('stale_market');out[key]={price:p,at:q.at,source:q.source||'server_mark',reference:d.reference||q.source||'server_mark'};}catch(e){out[key]={error:'market_unavailable'};}if(!d.reference){out[d.sym]=out[key];if(!out[key].error){const sourceKey=out[key].reference+'|'+d.sym;if(!list.has(sourceKey))out[sourceKey]=out[key];}}}));for(const k of Object.keys(out)){const q=out[k];if(!q.error&&this.now()-q.at>5000)out[k]={error:'market_unavailable'};}return out;}
 symbols(u){return [...u.positions,...u.orders].map(p=>({sym:p.sym,reference:this.reference(p)}));}
 record(u,h){u.history.unshift({...h,id:randomUUID(),t:this.now()});u.history=u.history.slice(0,200);}
 open(u,o,px){const qty=o.notional*SCALE/px;if(qty<=0n)error('size_too_small');const p={id:randomUUID(),sym:o.sym,b:o.sym.replace(/USDT$/,''),side:o.side,reference:this.reference(o),lev:o.lev,margin:o.margin,notional:o.notional,qty,entry:px,openFee:o.openFee,t:this.now(),tp:null,sl:null};u.positions.unshift(p);u.fees+=o.openFee;this.record(u,{type:'open',positionId:p.id,sym:p.sym,side:p.side,reference:p.reference,lev:p.lev,margin:p.margin,qty:p.qty,price:px,fee:o.openFee,notional:o.notional});return p;}
 pnl(p,px){return (p.side==='long'?1n:-1n)*p.qty*(px-p.entry)/SCALE;}
 liquidating(p,px){return p.margin+this.pnl(p,px)<=maintenance(p.qty*px/SCALE)+fee(p.qty*px/SCALE);}
 close(u,p,px,bps=10000,reason='close'){
  const q=bps===10000?p.qty:p.qty*BigInt(bps)/10000n;
  const m=bps===10000?p.margin:p.margin*BigInt(bps)/10000n;
  if(q<=0n||m<=0n)error('size_too_small');
  const gross=(p.side==='long'?1n:-1n)*q*(px-p.entry)/SCALE;
  const netBefore=m+gross,n=q*px/SCALE,charged=min(fee(n),max(0n,netBefore));
  const credit=max(0n,netBefore-charged),insurance=max(0n,-netBefore);
  u.cash+=credit;u.fees+=charged;
  this.record(u,{type:reason,positionId:p.id,sym:p.sym,side:p.side,reference:this.reference(p),qty:q,margin:m,price:px,notional:n,fee:charged,pnl:gross,credit,insurance,closedBps:bps});
  if(bps===10000)u.positions=u.positions.filter(x=>x.id!==p.id);else{p.qty-=q;p.margin-=m;p.notional=p.qty*p.entry/SCALE;}
 }
 process(u,quotes){let changed=false;
  // Exits first. Missing prices never fabricate a fill/liquidation.
  for(const p of [...u.positions]){const q=this.quoteFor(p,quotes);if(!q||q.error)continue;const px=q.price;
   if(this.liquidating(p,px)){this.close(u,p,px,10000,'liquidation');changed=true;}
   else if(p.tp!==null&&((p.side==='long'&&px>=p.tp)||(p.side==='short'&&px<=p.tp))){this.close(u,p,px,10000,'take_profit');changed=true;}
   else if(p.sl!==null&&((p.side==='long'&&px<=p.sl)||(p.side==='short'&&px>=p.sl))){this.close(u,p,px,10000,'stop_loss');changed=true;}
  }
  for(const o of [...u.orders]){const q=this.quoteFor(o,quotes);if(!q||q.error)continue;const px=q.price;
   if((o.side==='long'&&px<=o.limit)||(o.side==='short'&&px>=o.limit)){this.open(u,o,px);u.orders=u.orders.filter(x=>x.id!==o.id);changed=true;}
  }
  return changed;
 }
 snapshot(u,quotes={}){
  const position=p=>{const q=this.quoteFor(p,quotes);const px=q&&!q.error?q.price:null;const pnl=px!==null?this.pnl(p,px):null;const l=BigInt(p.lev);
   // Analytic approximation of this platform model; fee rounding can move the trigger by one tick.
   const liq=p.side==='long'?ceil((p.qty*p.entry/SCALE-p.margin)*SCALE*10000n,p.qty*9945n):((p.margin+p.qty*p.entry/SCALE)*SCALE*10000n)/(p.qty*10055n);
   return {...p,margin:amount(p.margin),notional:amount(p.notional),qty:amount(p.qty),entry:amount(p.entry),openFee:amount(p.openFee),tp:p.tp===null?null:amount(p.tp),sl:p.sl===null?null:amount(p.sl),mark:px===null?null:amount(px),pnl:pnl===null?null:amount(pnl),roi:pnl===null?null:Number(pnl*1000000n/p.margin)/10000,liq:amount(max(0n,liq)),quoteAt:q?.at||null};};
  const positions=u.positions.map(position),locked=u.positions.reduce((a,p)=>a+p.margin,0n),reserved=u.orders.reduce((a,o)=>a+o.reserve,0n);
  const stale=positions.some(p=>p.pnl===null);let up=0n;for(const p of u.positions){const q=this.quoteFor(p,quotes);if(q&&!q.error)up+=this.pnl(p,q.price);}
  return {ok:true,mode:'platform',revision:u.revision,asOf:this.now(),cash:amount(u.cash),spot:amount(u.spot),lockedMargin:amount(locked),reservedMargin:amount(reserved),walletBalance:amount(u.cash+locked+reserved),unrealizedPnl:stale?null:amount(up),equity:stale?null:amount(u.cash+locked+reserved+up),fees:amount(u.fees),positions,orders:u.orders.map(o=>({...o,margin:amount(o.margin),notional:amount(o.notional),limit:amount(o.limit),openFee:amount(o.openFee),reserve:amount(o.reserve)})),history:u.history.map(h=>Object.fromEntries(Object.entries(h).map(([k,v])=>[k,typeof v==='bigint'?amount(v):v]))),marketStatus:stale?'unavailable':'ok',rules:{feeRate:0.0005,maintenanceRate:0.005,maxLeverage:100,isolated:true,markReferencePrices:true,perPositionReference:true,realFunds:false,funding:false,exchangeExecution:false,apxInternalMarket:true}};
 }
 state(id){return this.queue(async()=>{if(this.synchronize)await this.synchronize();id=String(id);const exists=this.users[id];const u=clone(exists||this.initial());const quotes=await this.prices(this.symbols(u));const changed=this.process(u,quotes);if(changed)u.revision++;if(!exists||changed)await this.save(id,u);return this.snapshot(u,quotes);});}
 operation(id,b){return this.queue(async()=>{
  if(this.synchronize)await this.synchronize();id=String(id);validateOperation(b);
  if(typeof b.key!=='string'||!/^[-a-zA-Z0-9]{16,80}$/.test(b.key))error('idempotency_key_required');
  const signature=digest(b),u=clone(this.users[id]||this.initial());const previous=u.keys.find(x=>x.key===b.key);
  if(previous){if(previous.hash!==signature)error('idempotency_conflict');return {...this.snapshot(u,await this.prices(this.symbols(u))),replayed:true};}
  if(!Number.isInteger(b.revision)||b.revision!==u.revision)error('state_conflict');
  if(!['transfer','open','cancel','close','close_all','leverage','tpsl'].includes(b.action))error('bad_action');
  let target=null;const symbols=this.symbols(u);
  if(b.action==='open'){if(typeof b.sym!=='string'||!/^[A-Z0-9]{2,16}USDT$/.test(b.sym)||false)error('unsupported_symbol');symbols.push(b.sym);}
  if(['close','leverage','tpsl'].includes(b.action)){target=u.positions.find(p=>p.id===b.id);if(!target)error('position_not_found');}
  const quotes=await this.prices(symbols);
  const px=(sym,reference)=>{const q=quotes[reference?reference+'|'+sym:sym];if(!q||q.error)error('market_unavailable');return q.price;};
  // Do not let manual changes bypass a server stop/liquidation already due.
  const triggered=this.process(u,quotes);
  if(target&&!u.positions.some(p=>p.id===target.id)){u.revision++;await this.save(id,u);error('position_already_settled');}
  if(b.action==='transfer'){
   const a=fixed(b.amount);if(a<=0n)error('bad_amount');
   if(b.direction==='to_futures'){if(a>u.spot)error('insufficient_balance');u.spot-=a;u.cash+=a;}
   else if(b.direction==='to_spot'){if(a>u.cash)error('insufficient_balance');u.cash-=a;u.spot+=a;}else error('bad_direction');
   this.record(u,{type:'transfer',direction:b.direction,credit:a});
  }else if(b.action==='open'){
   if(!['long','short'].includes(b.side)||!Number.isInteger(b.lev)||b.lev<1||b.lev>100||!['market','limit'].includes(b.type))error('bad_order');
   if(u.positions.length+u.orders.length>=50)error('position_limit');
   const m=fixed(b.margin);if(m<SCALE/100n||m>1000000n*SCALE)error('bad_margin');
   const n=m*BigInt(b.lev),f=fee(n);if(m+f>u.cash)error('insufficient_balance');const current=px(b.sym);
   const o={id:randomUUID(),sym:b.sym,b:b.sym.replace(/USDT$/,''),side:b.side,reference:quotes[b.sym].reference,lev:b.lev,margin:m,notional:n,openFee:f,reserve:m+f,t:this.now()};
   if(b.type==='limit'){o.limit=fixed(b.limit);if(o.limit<=0n||o.limit>current*100n||o.limit<current/100n)error('bad_limit');}
   u.cash-=m+f;
   if(b.type==='market'||(b.side==='long'&&current<=o.limit)||(b.side==='short'&&current>=o.limit))this.open(u,o,current);
   else{u.orders.unshift(o);this.record(u,{type:'limit',orderId:o.id,sym:o.sym,side:o.side,reference:o.reference,lev:o.lev,margin:o.margin,price:o.limit,fee:0n,notional:n});}
  }else if(b.action==='cancel'){
   const o=u.orders.find(o=>o.id===b.id);if(!o)error('order_not_found');u.cash+=o.reserve;u.orders=u.orders.filter(x=>x.id!==o.id);this.record(u,{type:'cancel',orderId:o.id,sym:o.sym,side:o.side,credit:o.reserve});
  }else if(b.action==='close'){
   if(!Number.isInteger(b.bps)||b.bps<1||b.bps>10000)error('bad_close_fraction');this.close(u,target,px(target.sym,this.reference(target)),b.bps);
  }else if(b.action==='close_all'){
   for(const p of u.positions)px(p.sym,this.reference(p));for(const p of [...u.positions])this.close(u,p,px(p.sym,this.reference(p)));
  }else if(b.action==='leverage'){
   if(!Number.isInteger(b.lev)||b.lev<1||b.lev>100)error('bad_leverage');const current=px(target.sym,this.reference(target));
   const next=ceil(target.qty*target.entry/SCALE,BigInt(b.lev)),diff=target.margin-next;
   if(diff<0n&&-diff>u.cash)error('insufficient_balance');const prospective={...target,margin:next};if(this.liquidating(prospective,current))error('unsafe_leverage');
   u.cash+=diff;target.margin=next;target.lev=b.lev;this.record(u,{type:'leverage',positionId:target.id,sym:target.sym,lev:b.lev,margin:target.margin});
  }else if(b.action==='tpsl'){
   const current=px(target.sym,this.reference(target)),tp=b.tp===null?null:fixed(b.tp),sl=b.sl===null?null:fixed(b.sl);
   if(tp!==null&&(tp<=0n||(target.side==='long'?tp<=current:tp>=current)))error('bad_take_profit');
   if(sl!==null&&(sl<=0n||(target.side==='long'?sl>=current:sl<=current)))error('bad_stop_loss');target.tp=tp;target.sl=sl;this.record(u,{type:'tpsl',positionId:target.id,sym:target.sym,tp:target.tp,sl:target.sl});
  }
  u.revision++;u.keys.push({key:b.key,hash:signature});u.keys=u.keys.slice(-500);await this.save(id,u);
  return this.snapshot(u,quotes);
 });}
 tick(){return this.queue(async()=>{if(this.synchronize)await this.synchronize();const symbols=Object.values(this.users).flatMap(u=>this.symbols(u));if(!symbols.length)return;const quotes=await this.prices(symbols);for(const [id,current] of Object.entries(this.users)){const u=clone(current);if(this.process(u,quotes)){u.revision++;await this.save(id,u);}}});}
}

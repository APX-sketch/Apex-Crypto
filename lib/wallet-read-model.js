/* Read-only presentation. Never feeds execution, conversion or settlement prices. */
import {readFile} from 'node:fs/promises';
export const COIN_NAMES={APX:'Apex',BTC:'Bitcoin',ETH:'Ethereum',USDT:'Tether',USDC:'USD Coin',BNB:'BNB',SOL:'Solana',XRP:'XRP',ADA:'Cardano',DOGE:'Dogecoin',TRX:'TRON',TON:'Toncoin',LTC:'Litecoin',BCH:'Bitcoin Cash',DOT:'Polkadot',AVAX:'Avalanche',LINK:'Chainlink',SHIB:'Shiba Inu',TWT:'Trust Wallet Token',JST:'JUST',WBTC:'Wrapped Bitcoin',BONK:'Bonk',PEPE:'Pepe',UNI:'Uniswap',ATOM:'Cosmos',ETC:'Ethereum Classic',FIL:'Filecoin',NEAR:'NEAR Protocol',APT:'Aptos',ARB:'Arbitrum',OP:'Optimism',SUI:'Sui',DAI:'Dai',FDUSD:'First Digital USD',BUSD:'Binance USD',TUSD:'TrueUSD',XLM:'Stellar',ALGO:'Algorand',VET:'VeChain',AAVE:'Aave',ICP:'Internet Computer',INJ:'Injective',MKR:'Maker',WIF:'dogwifhat',FLOKI:'Floki',GALA:'Gala',SAND:'The Sandbox',MANA:'Decentraland',AXS:'Axie Infinity',EOS:'EOS',XTZ:'Tezos',USDE:'Ethena USDe',POL:'Polygon',MATIC:'Polygon',FET:'Artificial Superintelligence Alliance',RUNE:'THORChain',CRV:'Curve DAO Token',KAS:'Kaspa',HBAR:'Hedera',TAO:'Bittensor',RENDER:'Render',RNDR:'Render',FTM:'Fantom',LDO:'Lido DAO',QNT:'Quant',EGLD:'MultiversX'};
const time=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?(n<1e11?n*1000:n):Date.parse(String(v||''));};
export function isAdministrativeRecord(r){
 if(!r||r.userVisible===false||r.visibility==='internal')return true;
 const types=[r.type,r.kind,r.category,r.action,r.rawKind,r.rawType].filter(Boolean).join(' ').toLowerCase();
 if(/(^|[\s_])admin([\s_]|$)|^adm_[cd]$|balance_adjust|wallet_correct|setbalances|applydeltas|manual_adjust|^adjust$|^adj$/.test(types))return true;
 const origin=[r.counterparty,r.fromName,r.from,r.source,r.note,r.memo].filter(Boolean).join(' ');
 return /الإدارة|من الإدارة|تعديل رصيد يدوي|تصحيح محفظة من الإدارة|شحن رصيد من الإدارة|\bADMIN\b|\bCOMMISSION\b/i.test(origin);
}
export function isAdministrativeNotice(n){return !n||n.userVisible===false||n.visibility==='internal'||/^admin(?:_|$)/i.test(String(n.type||n.category||''));}
export function userNotifications(rows,now=Date.now()){
 // رسائل الإدارة المرسلة للمستخدم (kind:'admin') تظهر له حتى انتهاء مدّتها (30 يوماً)؛
 // أمّا السجلات/التنبيهات الداخلية (visibility:'internal' أو type/category يبدأ بـadmin_) فتبقى مخفيّة.
 return (Array.isArray(rows)?rows:[]).filter(n=>!isAdministrativeNotice(n)&&!(n.expiresAt&&Number(n.expiresAt)<=now)).map(n=>({...n,at:time(n.at??n.receivedAt??n.t??n.time??n.createdAt??n.created_at)})).filter(n=>Number.isFinite(n.at)&&n.at<=now+60000&&n.at+30*86400000>now).sort((a,b)=>b.at-a.at);
}
export function createWalletReadModel({seedPath,proxy,now=Date.now,referenceLoader=async()=>{const r=await fetch('https://api.coinpaprika.com/v1/tickers',{signal:AbortSignal.timeout(6000),redirect:'error',headers:{Accept:'application/json'}});if(!r.ok)throw Error('reference_unavailable');return r.json();}}){
 const names={...COIN_NAMES},references=new Map();let seedFlight,loaded=false,referenceFlight,referenceAt=0,exchangeFlight,exchangeAt=0,exchange=[];
 async function load(){if(loaded)return;if(seedFlight)return seedFlight;seedFlight=(async()=>{try{const d=JSON.parse(await readFile(seedPath,'utf8'));for(const a of d.assets||[]){const c=String(a.baseAsset||'').toUpperCase();if(/^[A-Z0-9]{1,20}$/.test(c)&&typeof a.name==='string')names[c]=a.name.slice(0,90);}}catch(_){}loaded=true;})().finally(()=>seedFlight=null);return seedFlight;}
 async function exchangeRows(){if(now()-exchangeAt<15000)return exchange;if(exchangeFlight)return exchangeFlight;exchangeFlight=(async()=>{try{let timer;let d;try{d=await Promise.race([proxy.get('/api/v3/ticker/24hr',{},10000),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('quote_timeout')),6500);})]);}finally{clearTimeout(timer);}if(Array.isArray(d)){exchange=d;exchangeAt=now();}}catch(_){}return exchange;})().finally(()=>exchangeFlight=null);return exchangeFlight;}
 async function referenceRows(){if(referenceFlight)return referenceFlight;if(referenceAt&&now()-referenceAt<60000)return;referenceAt=now();referenceFlight=(async()=>{try{const raw=await referenceLoader();const sorted=(Array.isArray(raw)?raw:[]).slice().sort((a,b)=>(a.rank||999999)-(b.rank||999999));const used=new Set();for(const a of sorted){const c=String(a.symbol||'').toUpperCase(),q=a.quotes?.USD,p=Number(q?.price),at=time(a.last_updated);if(!/^[A-Z0-9]{1,20}$/.test(c)||used.has(c))continue;used.add(c);if(a.name)names[c]=String(a.name).slice(0,90);if(Number.isFinite(p)&&p>0&&Number.isFinite(at)&&now()-at<=15*60000&&at<=now()+60000)references.set(c,{price:p,pct:Number(q.percent_change_24h)||0,asOf:at,source:'coinpaprika_usd_reference',status:'reference',referenceOnly:true});}}catch(_){} })().finally(()=>referenceFlight=null);return referenceFlight;}
 async function resolve(coins,canonical){await load();const out={};const missing=[];
 for(const c of coins){const q=canonical[c],p=q?.price;if(p!=null&&Number.isFinite(Number(p))&&Number(p)>0)out[c]={...q,price:Number(p),name:names[c]||null,referenceOnly:false};else missing.push(c);}
 if(missing.length){const tickers=await exchangeRows();const map=new Map(tickers.map(t=>[t.symbol,t]));for(const c of missing){const t=map.get(c+'USDT'),p=Number(t?.lastPrice),at=time(t?.closeTime);if(p>0&&Number.isFinite(p)&&Number.isFinite(at)&&now()-at<=120000&&at<=now()+60000)out[c]={price:p,pct:Number(t.priceChangePercent)||0,source:'exchange_spot_display',asOf:at,status:'ok',referenceOnly:true};}}
 if(missing.some(c=>!out[c])){await referenceRows();for(const c of missing){const q=references.get(c);if(!out[c]&&q&&now()-q.asOf<=15*60000)out[c]={...q};}}
 for(const c of coins){out[c]={...(out[c]||{price:null,pct:0,asOf:null,source:'unavailable',status:'unavailable',referenceOnly:true}),name:names[c]||null};}return out;
 }
 return {resolve,metadata:async coins=>{await load();return Object.fromEntries(coins.map(c=>[c,{name:names[c]||null}]));}};
}

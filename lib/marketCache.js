// Shared market cache: batched price-only requests, slow metadata, bounded retries.
import {binanceFetch} from './binanceHosts.js';
const duration=(v,d,min,max)=>Math.max(min,Math.min(max,Number(v)||d));
const symbol=s=>/^[A-Z0-9]{4,20}$/.test(s||'');
const slim=t=>({s:t.symbol,c:t.lastPrice,P:t.priceChangePercent,q:t.quoteVolume,h:t.highPrice,l:t.lowPrice,v:t.volume});
const qs=list=>'symbols='+encodeURIComponent(JSON.stringify(list));
export class MarketCache {
 constructor({refreshMs,fullMs,hotCount,watchMs,watchLimit,metadataMs,fetchData=binanceFetch}={}){
  this.fetchData=typeof fetchData==='function'?fetchData:binanceFetch;
  this.hotMs=duration(refreshMs,300000,30000,3600000);
  this.fullMs=duration(fullMs,172800000,86400000,604800000);
  this.watchMs=duration(watchMs,10000,10000,300000);
  this.metadataMs=duration(metadataMs,300000,300000,3600000);
  this.watchLimit=duration(watchLimit,80,1,300);this.hotCount=hotCount||150;
  this.map=new Map();this.hot=[];this.freshAt=new Map();this.metadataAt=new Map();
  this.pending=new Map();this.required=new Set();this.demand=new Map();this.retryAt=new Map();
  this.updatedAt=0;this._t1=null;this._t2=null;this._t3=null;this._fullFlight=null;
  this._fullRetryAt=0;this._fullFailures=0;this._watchBusy=false;this._watchCur=0;
  this._stats={fullRequests:0,priceRequests:0,metadataRequests:0,errors:0,upstreamJsonBytes:0};
 }
 stats(){return {...this._stats,cachedSymbols:this.map.size,activeSymbols:this.demandActive(),requiredSymbols:this.required.size,priceTtlMs:this.watchMs,metadataTtlMs:this.metadataMs,fullTtlMs:this.fullMs,fullRetryInMs:Math.max(0,this._fullRetryAt-Date.now())};}
 start(){if(this._t2||this._t3)return;this.ensureReady().catch(e=>console.warn('[marketCache]',e.message));
  this._t2=setInterval(()=>this.refreshFull().catch(()=>{}),this.fullMs);
  this._t3=setInterval(()=>this.refreshWatch().catch(()=>{}),this.watchMs);
  this._t2.unref?.();this._t3.unref?.();
 }
 stop(){for(const k of ['_t1','_t2','_t3']){if(this[k])clearInterval(this[k]);this[k]=null;}}
 // "Ready" means the FULL spot snapshot ran, not "some symbol happens to be
 // cached". TradFi synthetic symbols share this cache, and the old check let
 // one of them block the full load forever (=> catalog 503).
 async ensureReady(){if(this.updatedAt&&Date.now()-this.updatedAt<this.fullMs)return;if(this._fullFlight)return this._fullFlight;return this.refreshFull();}
 async refreshFull(){
  if(this._fullFlight)return this._fullFlight;
  if(this.updatedAt&&Date.now()-this.updatedAt<this.fullMs)return;
  if(Date.now()<this._fullRetryAt){if(this.updatedAt)return;throw Error('market_retry_later');}
  const work=Promise.resolve().then(async()=>{this._stats.fullRequests++;
   // The full 24h ticker is ~1.2 MB; on a cold cloud instance 8s is too tight.
   const arr=await this.fetchData('/api/v3/ticker/24hr','',{timeoutMs:15000});
   if(!Array.isArray(arr)||!arr.length)throw Error('invalid_market_response');
   this._stats.upstreamJsonBytes+=Buffer.byteLength(JSON.stringify(arr));
   const now=Date.now(),next=new Map();
   for(const t of arr){if(!symbol(t?.symbol)||!Number.isFinite(Number(t.lastPrice))||Number(t.lastPrice)<=0)continue;
    next.set(t.symbol,slim(t));
    if(now-(this.freshAt.get(t.symbol)||0)<this.watchMs&&this.map.has(t.symbol))next.set(t.symbol,{...slim(t),c:this.map.get(t.symbol).c});
    else this.freshAt.set(t.symbol,now);
    this.metadataAt.set(t.symbol,now);
   }
   if(!next.size)throw Error('invalid_market_response');
   // Merge instead of replace: the same cache also carries TradFi/synthetic
   // symbols that Binance does not return, and wiping them breaks those pages.
   for(const [sym,row] of next)this.map.set(sym,row);
   this.hot=this.getAll().slice(0,600).map(t=>t.s);this.updatedAt=now;this._fullFailures=0;
  }).catch(e=>{
   this._stats.errors++;this._stats.lastError=String(e&&e.message||e).slice(0,120);
   // Cold starts fail once in a while (slow egress, blocked host). Retry in
   // seconds, not the 30-minute lock that used to keep the whole catalog 503.
   const n=this._fullFailures++;
   this._fullRetryAt=Date.now()+(n<2?5000:Math.min(1800000,60000*2**Math.min(n-2,5)));
   throw e;
  })
   .finally(()=>{this._fullFlight=null;});this._fullFlight=work;return work;
 }
 setRequiredSymbols(list){this.required=new Set((list||[]).filter(s=>this.map.has(s)));}
 touch(list){const now=Date.now();this.demandActive();for(const raw of Array.isArray(list)?list.slice(0,this.watchLimit):[]){const s=String(raw||'').trim().toUpperCase();if(symbol(s)&&this.map.has(s)&&(this.demand.has(s)||this.demand.size<1200))this.demand.set(s,now);}}
 demandActive(){const now=Date.now();for(const [s,t]of this.demand)if(now-t>Math.max(60000,this.watchMs*2))this.demand.delete(s);return this.demand.size;}
 async refreshSymbols(list,{maxAgeMs=this.watchMs,metadata=true}={}){
  const syms=[...new Set(list||[])].filter(s=>this.map.has(s));
  const due=[],joins=[];const now=Date.now();maxAgeMs=duration(maxAgeMs,this.watchMs,500,300000);
  for(const s of syms){if(this.pending.has(s)){joins.push(this.pending.get(s));continue;}
   if(now-(this.freshAt.get(s)||0)>=maxAgeMs||(metadata&&now-(this.metadataAt.get(s)||0)>=this.metadataMs)){
    if(now<(this.retryAt.get(s)||0)){if(maxAgeMs<5000)throw Error('market_retry_later');continue;}due.push(s);
   }
  }
  for(let i=0;i<due.length;i+=100){const batch=due.slice(i,i+100);
   const work=Promise.resolve().then(async()=>{
    const needsMeta=metadata&&batch.some(s=>Date.now()-(this.metadataAt.get(s)||0)>=this.metadataMs);
    this._stats[needsMeta?'metadataRequests':'priceRequests']++;
    const arr=await this.fetchData(needsMeta?'/api/v3/ticker/24hr':'/api/v3/ticker/price',qs(batch),{timeoutMs:12000});
    if(!Array.isArray(arr))throw Error('invalid_market_response');
    this._stats.upstreamJsonBytes+=Buffer.byteLength(JSON.stringify(arr));const received=Date.now();
    for(const t of arr){const p=Number(needsMeta?t.lastPrice:t.price);if(!batch.includes(t.symbol)||!Number.isFinite(p)||p<=0)continue;
     this.map.set(t.symbol,needsMeta?slim(t):{...this.map.get(t.symbol),c:String(t.price)});
     this.freshAt.set(t.symbol,received);if(needsMeta)this.metadataAt.set(t.symbol,received);this.retryAt.delete(t.symbol);
    }
    // Missing entries must not receive a fabricated fresh timestamp.
    for(const s of batch)if((this.freshAt.get(s)||0)<received)this.retryAt.set(s,received+30000);
   }).catch(e=>{this._stats.errors++;for(const s of batch)this.retryAt.set(s,Date.now()+30000);throw e;})
    .finally(()=>{for(const s of batch)this.pending.delete(s);});
   for(const s of batch)this.pending.set(s,work);joins.push(work);
  }
  await Promise.all(joins);
 }
 // Visible prices refresh only when a browser explicitly asks. Do not keep
 // scrolling-away rows alive through a residual demand lease.
 // Open orders remain independent of browser visibility.
 async refreshWatch(){if(this._watchBusy||!this.required.size)return;
  this._watchBusy=true;try{await this.refreshSymbols([...this.required],{maxAgeMs:1000,metadata:false});}finally{this._watchBusy=false;}
 }
 refreshHot(){return this.refreshWatch();}
 async refresh(){if(!this.map.size)return this.ensureReady();return this.refreshWatch();}
 getAll(){return [...this.map.values()].sort((a,b)=>(Number(b.q)||0)-(Number(a.q)||0));}
 get(s){return this.map.get(String(s||'').toUpperCase())||null;}
 getMany(list){return (list||[]).map(s=>this.get(s)).filter(Boolean);}
}

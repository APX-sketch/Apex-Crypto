// In-process cache for PUBLIC market data only. No timers, accounts or mutations.
export class PublicDataCache {
 constructor({maxEntries=512,maxBytes=32*1024*1024,maxEntryBytes=8*1024*1024,maxInflight=64,retryMs=10000,maxRetryMs=60000,now=Date.now}={}){
  Object.assign(this,{maxEntries,maxBytes,maxEntryBytes,maxInflight,retryMs,maxRetryMs,now});this.cache=new Map();this.flight=new Map();this.failures=new Map();this.bytes=0;
  this.counters={hits:0,misses:0,joined:0,loads:0,errors:0,retryBlocked:0,oversizeSkipped:0,estimatedLoadedJsonBytes:0};
 }
 _remove(key){const v=this.cache.get(key);if(v){this.bytes-=v.bytes;this.cache.delete(key);}}
 _prune(){const now=this.now();for(const [key,v]of this.cache)if(now>=v.expiresAt)this._remove(key);}
 async get(key,load,{ttlMs=10000}={}){
  if(typeof key!=='string'||key.length>20000||typeof load!=='function')throw Error('bad_public_cache_request');
  ttlMs=Math.max(0,Math.min(7*86400000,Number(ttlMs)||0));const now=this.now(),hit=this.cache.get(key);
  // Each caller's freshness requirement is respected, including a zero-TTL bypass.
  if(ttlMs>0&&hit&&now<hit.expiresAt&&now-hit.at<ttlMs){this.cache.delete(key);this.cache.set(key,hit);this.counters.hits++;return hit.data;}
  if(this.flight.has(key)){this.counters.joined++;return this.flight.get(key);}
  const failure=this.failures.get(key);if(failure&&now<failure.until){this.counters.retryBlocked++;throw Error('public_data_retry_later');}
  if(this.flight.size>=this.maxInflight)throw Error('public_data_busy');this.counters.misses++;
  const job=Promise.resolve().then(async()=>{
   this.counters.loads++;const data=await load();
   if(data==null)throw Error('invalid_public_data');
   let bytes=0;try{bytes=Buffer.byteLength(JSON.stringify(data));}catch{throw Error('invalid_public_json');}
   this.counters.estimatedLoadedJsonBytes+=bytes;this.failures.delete(key);this._remove(key);this._prune();
   if(ttlMs>0&&bytes<=Math.min(this.maxEntryBytes,this.maxBytes)){
    while(this.cache.size>=this.maxEntries||this.bytes+bytes>this.maxBytes){const oldest=this.cache.keys().next().value;if(oldest===undefined)break;this._remove(oldest);}
    const at=this.now();this.cache.set(key,{data,bytes,at,expiresAt:at+ttlMs});this.bytes+=bytes;
   }else if(ttlMs>0)this.counters.oversizeSkipped++;
   return data;
  }).catch(error=>{this.counters.errors++;const count=(this.failures.get(key)?.count||0)+1;
   const until=this.now()+Math.min(this.maxRetryMs,this.retryMs*2**Math.min(count-1,6));
   if(!this.failures.has(key)&&this.failures.size>=this.maxEntries)this.failures.delete(this.failures.keys().next().value);
   this.failures.set(key,{count,until});throw error;
  }).finally(()=>this.flight.delete(key));this.flight.set(key,job);return job;
 }
 stats(){this._prune();return {...this.counters,entries:this.cache.size,bytes:this.bytes,inflight:this.flight.size,retryKeys:this.failures.size,measurement:'Per-process public JSON cache; loaded JSON size is not outbound wire bytes or provider billing.'};}
}

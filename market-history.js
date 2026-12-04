// Paged public OHLCV history: cached, coalesced, sorted and de-duplicated.
export function createHistoryLoader(proxy,{maxBars=5000,ttlMs=600000,maxEntries=64,maxInflight=16}={}){
  const cache=new Map(),inflight=new Map();
  return async function history(symbol,interval,want,end){
    want=Math.min(maxBars,Math.max(1,Math.floor(Number(want)||1000)));
    const key=[symbol,interval,want,end||'latest'].join('|'),hit=cache.get(key);
    if(hit&&Date.now()-hit.at<ttlMs)return hit.data;
    if(inflight.has(key))return inflight.get(key);
    if(inflight.size>=maxInflight)throw new Error('market_busy');
    const work=(async()=>{
      const bars=new Map();let endTime=end==null?null:Number(end),previousOldest=Infinity;
      // Some providers cap pages below 1000; a short page isn't proof of history exhaustion.
      for(let attempt=0;attempt<40&&bars.size<want;attempt++){
        const params={symbol,interval,limit:Math.min(1000,want-bars.size)};
        if(endTime!=null)params.endTime=endTime;
        const page=await proxy.get('/api/v3/klines',params,60000);
        if(!Array.isArray(page))throw new Error('invalid_market_history');
        const clean=page.filter(b=>Array.isArray(b)&&b.length>=6&&b.slice(0,6).every(v=>Number.isFinite(Number(v)))&&Number(b[0])>=0&&Number(b[2])>=Math.max(Number(b[1]),Number(b[4]))&&Number(b[3])<=Math.min(Number(b[1]),Number(b[4]))).sort((a,b)=>Number(a[0])-Number(b[0]));
        if(!clean.length)break;
        const oldest=Number(clean[0][0]);if(oldest>=previousOldest)break;
        let added=0;
        for(const b of clean){const time=Number(b[0]);if(endTime!=null&&time>endTime)continue;if(!bars.has(time)){bars.set(time,b);added++;}}
        if(!added)break;previousOldest=oldest;endTime=oldest-1;
      }
      const data=Array.from(bars.values()).sort((a,b)=>Number(a[0])-Number(b[0])).slice(-want);
      if(!cache.has(key)&&cache.size>=maxEntries)cache.delete(cache.keys().next().value);
      cache.set(key,{at:Date.now(),data});return data;
    })().finally(()=>inflight.delete(key));inflight.set(key,work);return work;
  };
}

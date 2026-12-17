// Bounded in-memory PUBLIC market cache. No stale financial prices or background loops.
import { binanceFetch } from './binanceHosts.js';
import { PublicDataCache } from './public-data-cache.js';
const PATHS=new Set(['/api/v3/ticker/24hr','/api/v3/ticker/price','/api/v3/depth','/api/v3/klines','/api/v3/exchangeInfo']);
export class BinanceProxy {
 constructor({fetchData=binanceFetch,...limits}={}){this.fetchData=fetchData;this.memory=new PublicDataCache(limits);}
 stats(){return this.memory.stats();}
 async get(path,params={},ttlMs=10000,options={}){
  if(!PATHS.has(path))throw Error('bad_market_path');
  const query=new URLSearchParams(params);query.sort();const qs=query.toString();
  const floor=path==='/api/v3/exchangeInfo'?3600000:(path==='/api/v3/klines'&&Number(params.limit)<=2?1500:10000);
  ttlMs=Math.max(floor,Math.min(7*86400000,Number(ttlMs)||10000));
  const callOptions={allowAlt:path!=='/api/v3/klines',cacheMs:ttlMs};
  if(Number.isFinite(Number(options.timeoutMs)))callOptions.timeoutMs=Number(options.timeoutMs);
  return this.memory.get(path+'?'+qs,()=>this.fetchData(path,qs,callOptions),{ttlMs});
 }
}

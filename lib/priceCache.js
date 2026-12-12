// Home prices reuse the shared market feed; no duplicate external polling.
import {EventEmitter} from 'node:events';
import {binanceFetch} from './binanceHosts.js';
export class PriceCache extends EventEmitter {
 constructor({symbols=[],refreshMs=30000,alertThreshold=5,alertSymbols=[],fetchData}={}){
  super();this.symbols=[...new Set(symbols)];this.refreshMs=Math.max(30000,Math.min(300000,Number(refreshMs)||30000));
  this.alertThreshold=alertThreshold;this.alertSymbols=new Set(alertSymbols);this.fetchData=fetchData;
  this.cache=new Map();this.alerts=[];this._lastAlerted=new Map();this._timer=null;this._flight=null;
  this._lastRefresh=0;this._retryAt=0;this._failures=0;this._stats={refreshes:0,errors:0};
 }
 start(){if(this._timer)return;this.refresh().catch(()=>{});this._timer=setInterval(()=>this.refresh().catch(()=>{}),this.refreshMs);this._timer.unref?.();}
 stop(){if(this._timer)clearInterval(this._timer);this._timer=null;}
 async refresh({maxAgeMs=this.refreshMs,metadata=true}={}){
  if(this._flight)return this._flight;
  const now=Date.now();if(now-this._lastRefresh<Math.max(500,Number(maxAgeMs)||this.refreshMs))return;
  if(now<this._retryAt)return;
  const work=Promise.resolve().then(async()=>{
   this._stats.refreshes++;
   const data=this.fetchData?await this.fetchData(this.symbols,{maxAgeMs,metadata}):await binanceFetch('/api/v3/ticker/24hr','symbols='+encodeURIComponent(JSON.stringify(this.symbols)));
   const list=Array.isArray(data)?data:[data];let valid=0;
   for(const t of list){if(!t||!this.symbols.includes(t.symbol)||!Number.isFinite(Number(t.lastPrice))||Number(t.lastPrice)<=0)continue;
    const at=this.fetchData?Number(t.updatedAt):Date.now();if(!Number.isFinite(at)||at<=0)continue;
    const entry={symbol:t.symbol,price:Number(t.lastPrice),changePct24h:Number(t.priceChangePercent),high:Number(t.highPrice),low:Number(t.lowPrice),volume:Number(t.volume),updatedAt:at};
    this.cache.set(t.symbol,entry);this._maybeAlert(entry);valid++;
   }
   if(!valid)throw Error('price_unavailable');this._lastRefresh=Date.now();this._retryAt=0;this._failures=0;this.emit('update',this.getAll());
  }).catch(e=>{this._stats.errors++;this._retryAt=Date.now()+Math.min(300000,30000*2**Math.min(this._failures++,4));if(this.listenerCount('error'))this.emit('error',e);})
   .finally(()=>{this._flight=null;});this._flight=work;return work;
 }
 _maybeAlert(e){if(!this.alertSymbols.has(e.symbol)||Math.abs(e.changePct24h)<this.alertThreshold)return;const key=`${e.symbol}:${Math.round(e.changePct24h)}`;if(this._lastAlerted.get(e.symbol)===key)return;this._lastAlerted.set(e.symbol,key);
  const alert={symbol:e.symbol,changePct24h:e.changePct24h,price:e.price,direction:e.changePct24h>=0?'up':'down',threshold:this.alertThreshold,at:e.updatedAt};this.alerts.unshift(alert);if(this.alerts.length>100)this.alerts.pop();this.emit('alert',alert);
 }
 get(s){return this.cache.get(s)||null;}getAll(){return [...this.cache.values()];}getAlerts(){return this.alerts;}
 stats(){return {...this._stats,cachedSymbols:this.cache.size,refreshMs:this.refreshMs,retryAt:this._retryAt};}
}

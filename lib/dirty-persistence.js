import {createHash} from 'node:crypto';
// Key-level incremental checkpointing. Does not replace transactional financial writes.
export const fingerprint=value=>createHash('sha256').update(String(value)).digest('hex');
export class DirtyPersistence {
 constructor({flush,delayMs=5000,retryMs=30000}){this.flush=flush;this.delayMs=delayMs;this.retryMs=retryMs;this.keys=new Set();this.timer=null;this.flight=null;this.stats={flushes:0,errors:0};}
 mark(key){this.keys.add(key);this.schedule(this.delayMs);}
 schedule(ms){if(this.timer)return;this.timer=setTimeout(()=>{this.timer=null;this.drain().catch(()=>{});},ms);this.timer.unref?.();}
 async drain(){if(this.flight)return this.flight;if(!this.keys.size)return;const keys=[...this.keys];this.keys.clear();this.flight=(async()=>{this.stats.flushes++;try{await this.flush(keys);}catch(e){this.stats.errors++;for(const key of keys)this.keys.add(key);this.schedule(this.retryMs);throw e;}finally{this.flight=null;if(this.keys.size)this.schedule(this.delayMs);}})();return this.flight;}
 stop(){clearTimeout(this.timer);this.timer=null;}
}

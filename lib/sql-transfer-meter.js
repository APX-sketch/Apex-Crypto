// Estimates SQL application payloads. Never logs SQL values, credentials or user data.
// Does not alter SQL, scheduling, result values, rejection behavior or transactions.
export function createSqlTransferMeter(pool,{logMs=300000}={}){
 const startedAt=Date.now(),rows=new Map(),wrapped=new WeakSet();let lastBytes=0,lastAt=startedAt;
 const bytes=v=>{if(v==null)return 0;if(Buffer.isBuffer(v)||v instanceof Uint8Array)return v.byteLength;if(typeof v==='string')return Buffer.byteLength(v);if(Array.isArray(v))return v.reduce((n,x)=>n+bytes(x),0);if(v instanceof Date)return 24;if(typeof v==='object'){try{return Buffer.byteLength(JSON.stringify(v));}catch{return 0;}}return Buffer.byteLength(String(v));};
 function classify(sql,values){const text=String(sql||'').trim(),op=(text.match(/^(SELECT|INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|BEGIN|COMMIT|ROLLBACK|START|SET)/i)||[])[1]?.toUpperCase()||'OTHER';
  if(/\bkv_store\b/i.test(text))return op+':kv_store:'+((Array.isArray(values)&&values[0]==='apex-apx.json')?'apex-apx.json':'other');
  const table=(text.match(/\b(?:FROM|INTO|UPDATE|TABLE)\s+`?([a-zA-Z_][a-zA-Z0-9_]*)/i)||[])[1];return op+':'+(table||'other');
 }
 function wrap(target){if(!target||wrapped.has(target))return target;wrapped.add(target);
  for(const method of ['query','execute']){if(typeof target[method]!=='function')continue;const original=target[method];target[method]=function(...args){const sql=typeof args[0]==='string'?args[0]:args[0]?.sql;const values=args[1]??args[0]?.values;let key=classify(sql,values);if(!rows.has(key)&&rows.size>=80)key='OTHER:overflow';const r=rows.get(key)||{group:key,attempts:0,estimatedOutboundPayloadBytes:0};r.attempts++;r.estimatedOutboundPayloadBytes+=bytes(sql)+bytes(values);rows.set(key,r);return original.apply(this,args);};}
  return target;
 }
 wrap(pool);if(typeof pool.getConnection==='function'){const get=pool.getConnection;pool.getConnection=function(...args){return get.apply(this,args).then(wrap);};}
 function snapshot(){const elapsedMs=Math.max(1,Date.now()-startedAt),topGroups=[...rows.values()].sort((a,b)=>b.estimatedOutboundPayloadBytes-a.estimatedOutboundPayloadBytes),total=topGroups.reduce((n,r)=>n+r.estimatedOutboundPayloadBytes,0);return {startedAt,elapsedMs,estimatedOutboundPayloadBytes:total,estimatedPayloadBytesPerDay:Math.round(total*86400000/elapsedMs),measurement:'Attempted SQL text + serialized parameter payload estimate, not wire bytes or provider billing. Excludes result downloads, protocol/TLS, other network sources and instances. Reset on process restart.',topGroups:topGroups.slice(0,20)};}
 const timer=setInterval(()=>{const now=Date.now(),s=snapshot();console.log('[sql-transfer]',JSON.stringify({periodMs:now-lastAt,estimatedOutboundPayloadBytes:s.estimatedOutboundPayloadBytes-lastBytes,topGroups:s.topGroups.slice(0,5)}));lastAt=now;lastBytes=s.estimatedOutboundPayloadBytes;},logMs);timer.unref?.();
 return {snapshot,stop:()=>clearInterval(timer)};
}

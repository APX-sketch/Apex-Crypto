// Bounded public-response cache and payload-byte diagnostics. No account cache.
const policies=new Map([
 ['/api/prices',10000],['/api/markets',10000],['/api/ticker',10000],['/api/depth',5000],
 ['/api/klines',300000],['/api/exchangeInfo',21600000],['/api/coininfo',3600000],
 ['/api/futures-symbols',3600000],['/api/client-config',300000],['/api/alerts',30000],
]);
function ttlFor(req){const path=String(req.path||'');
 if(path==='/api/klines'&&Number(req.query.limit)>500)return 0; // Oversized old clients are capped by the route, not cached repeatedly.
 if(path==='/api/markets'&&req.query.symbols)return 0; // Per-symbol shared cache owns the 10s TTL, not a second response cache.
 if(/^\/api\/prices\/[A-Z0-9]{4,20}$/.test(path))return 10000;
 if(/^\/api\/futures-market\/(ticker|depth|klines)$/.test(path))return path.endsWith('/klines')?(Number(req.query.limit)<=2?5000:300000):5000;
 if(path==='/api/klines')return Number(req.query.limit)<=2?5000:(req.query.endTime!=null?86400000:300000);
 return policies.get(path)||0;
}
export function cachePublicResponses({maxEntries=512,maxBytes=32*1024*1024}={}){
 const cache=new Map();let bytes=0;
 const remove=k=>{const e=cache.get(k);if(e){bytes-=e.bytes;cache.delete(k);}};
 const middleware=(req,res,next)=>{
  if(req.method!=='GET'||req.headers.range)return next();const ttl=ttlFor(req);if(!ttl)return next();
  // Keys contain only market queries; the allowlist excludes every account route.
  const query=new URL(req.originalUrl,'http://localhost').searchParams;query.sort();
  if(query.toString().length>5000)return next();const key=req.path+'?'+query;
  const hit=cache.get(key);if(hit&&Date.now()-hit.at<ttl){res.setHeader('X-Public-Cache','HIT');
   res.setHeader('Cache-Control','private, max-age='+Math.floor(ttl/1000));
   if(hit.source)res.setHeader('X-Market-Source',hit.source);
   return res.status(200).type('json').send(hit.body);
  }if(hit)remove(key);
  const original=res.json.bind(res);res.json=function(data){
   if(res.statusCode!==200)return original(data);
   let body;try{body=JSON.stringify(data);}catch(_){return original(data);}
   if(body===undefined)return original(data);const size=Buffer.byteLength(body);
   res.setHeader('Cache-Control','private, max-age='+Math.floor(ttl/1000));res.setHeader('X-Public-Cache','MISS');
   if(size<=8*1024*1024&&size<=maxBytes){while(cache.size>=maxEntries||bytes+size>maxBytes)remove(cache.keys().next().value);
    remove(key);cache.set(key,{at:Date.now(),body,bytes:size,source:res.getHeader('X-Market-Source')});bytes+=size;
   }
   return res.type('json').send(body);
  };next();
 };
 middleware.stats=()=>({entries:cache.size,bytes});return middleware;
}
function group(path){if(/^\/api\/futures-market\//.test(path))return path;
 if(/^\/api\/prices\//.test(path))return '/api/prices/:symbol';
 if(/^\/api\/coin-logo\//.test(path))return '/api/coin-logo/:symbol';
 if(/^\/api\/square\/posts\/\d+\/(image|video)$/.test(path))return path.replace(/\/\d+\//,'/:id/');
 if(/^\/api\/(wallet|admin|auth|futures-v2|square)(\/|$)/.test(path))return path.split('/').slice(0,4).join('/').replace(/\d+/g,':id');
 if(path.startsWith('/api/'))return path.split('/').slice(0,4).join('/');
 return /\.(?:png|jpg|jpeg|webp|gif|svg|ico)$/i.test(path)?'static:images':/\.(?:mp4|webm|mov)$/i.test(path)?'static:video':/\.(?:js|css|woff2?)$/i.test(path)?'static:assets':'static:pages';
}
export function createBandwidthTools({logMs=300000}={}){
 const startedAt=Date.now(),rows=new Map();let totalBytes=0,totalRequests=0,lastBytes=0,lastAt=startedAt;
 const size=(chunk,enc)=>Buffer.isBuffer(chunk)||chunk instanceof Uint8Array?chunk.length:typeof chunk==='string'?Buffer.byteLength(chunk,typeof enc==='string'?enc:'utf8'):0;
 function middleware(req,res,next){let sent=0,done=false;const write=res.write,end=res.end;
  res.write=function(chunk,enc,cb){sent+=size(chunk,enc);return write.call(this,chunk,enc,cb);};
  res.end=function(chunk,enc,cb){sent+=size(chunk,enc);return end.call(this,chunk,enc,cb);};
  function finish(){if(done)return;done=true;let k=group(String(req.path||''));if(!rows.has(k)&&rows.size>=100)k='other';
   const r=rows.get(k)||{path:k,requests:0,bytes:0,notModified:0,gzipResponses:0};r.requests++;r.bytes+=sent;
   if(res.statusCode===304)r.notModified++;if(res.getHeader('Content-Encoding')==='gzip')r.gzipResponses++;
   rows.set(k,r);totalBytes+=sent;totalRequests++;
  }res.once('finish',finish);res.once('close',finish);next();
 }
 function snapshot(){const elapsed=Math.max(1,Date.now()-startedAt);return {startedAt,elapsedMs:elapsed,totalRequests,responsePayloadBytes:totalBytes,averagePayloadBytesPerHour:Math.round(totalBytes*3600000/elapsed),measurement:'HTTP response payload bytes after application gzip; excludes headers, TLS, upstream transfers, other instances and CDN. Not provider billable usage.',topRoutes:[...rows.values()].sort((a,b)=>b.bytes-a.bytes).slice(0,20)};}
 const timer=setInterval(()=>{const now=Date.now(),delta=totalBytes-lastBytes;console.log('[bandwidth]',JSON.stringify({periodMs:now-lastAt,responsePayloadBytes:delta,payloadMiB:+(delta/1048576).toFixed(3),top:snapshot().topRoutes.slice(0,5)}));lastBytes=totalBytes;lastAt=now;},logMs);timer.unref?.();
 return {middleware,snapshot,stop:()=>clearInterval(timer)};
}

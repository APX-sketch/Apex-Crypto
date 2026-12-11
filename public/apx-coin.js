/* APX: shared server price/history; holdings are always from the authenticated wallet.
   No browser price generation, local settlement, or legacy balance restoration. */
(function(root){'use strict';
 let config={price:0,chg:0,vol:0,enabled:true,asOf:0},busy=false;
 const listeners=new Set(),bars=new Map(),loading=new Map(),fetched=new Map();
 const token=()=>{try{const session=JSON.parse(localStorage.getItem('skygo_session')||'{}');return session.token||'';}catch(_){return '';}};
 async function request(path,privateRead){const headers={Accept:'application/json'};if(privateRead){const t=token();if(!t)throw Error('login_required');headers.Authorization='Bearer '+t;}
 const r=await fetch(path,{headers,cache:'no-store'});if(!r.ok)throw Error('apx_server_unavailable');return r.json();}
 function emit(){for(const f of listeners){try{f({...config});}catch(_){}}}
 async function refresh(){if(busy)return;busy=true;try{const next=await request('/api/apx');if(!Number.isFinite(Number(next.price))||Number(next.price)<=0)throw Error('bad_price');const changed=JSON.stringify(config)!==JSON.stringify(next);config={...next,price:Number(next.price)};if(changed)emit();}catch(_){/* Keep the last server value, never fabricate a replacement. */}finally{busy=false;}}
 function fetchBars(interval,limit){if(loading.has(interval))return loading.get(interval);const job=request('/api/apx/klines?interval='+encodeURIComponent(interval)+'&limit='+Math.max(2000,Number(limit)||2000)).then(raw=>{if(!Array.isArray(raw)||!raw.length)throw Error('empty_history');const valid=raw.filter(k=>Array.isArray(k)&&k.length>=6&&k.slice(0,6).every(v=>Number.isFinite(Number(v))));bars.set(interval,valid);fetched.set(interval,Date.now());return valid;}).finally(()=>loading.delete(interval));loading.set(interval,job);return job;}
 function klines(interval,limit){if(!bars.has(interval)||Date.now()-(fetched.get(interval)||0)>2500)fetchBars(interval,limit).catch(()=>{});return (bars.get(interval)||[]).slice(-Math.max(1,Number(limit)||2000)).map(k=>k.slice());}
 function hold(){try{return Math.max(0,Number(typeof wallet!=='undefined'?wallet.APX:0)||0);}catch(_){return 0;}}
 function ticker(){return {symbol:'APXUSDT',lastPrice:String(config.price||0),priceChangePercent:String(config.chg||0),priceChange:String(Number(config.price||0)*Number(config.chg||0)/100),highPrice:String(config.high||config.price||0),lowPrice:String(config.low||config.price||0),volume:String(config.vol||0),quoteVolume:String((config.vol||0)*(config.price||0)),marketDataMode:config.marketDataMode,asOf:config.asOf};}
 root.APX={BASE:'APX',SYM:'APXUSDT',is:s=>String(s).toUpperCase()==='APXUSDT',cfg:()=>({...config}),live:()=>Number(config.price)||0,hold,ticker,klines,klinesReady:iv=>bars.has(iv),orders:n=>request('/api/apx/orders?limit='+Math.min(200,Number(n)||50),true),history:n=>request('/api/apx/history?limit='+Math.min(5000,Number(n)||500)),onChange:f=>{if(typeof f==='function')listeners.add(f);return ()=>listeners.delete(f);},refresh,
 // No pretend liquidity: APX currently has no public exchange order book.
 depth:()=>({bids:[],asks:[],marketDataMode:'platform-no-public-orderbook'})};
 refresh();setInterval(()=>{if(!document.hidden)refresh();},3000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
})(window);

/* Purposeful loading states. No artificial delays and no shimmer over settled data. */
(function(){'use strict';
 const states=new WeakMap();
 function node(tag,cls){const e=document.createElement(tag);if(cls)e.className=cls;return e;}
 function bar(cls){return node('i','sk '+cls);}
 function skeleton(target,count=7){const table=target.tagName==='TBODY',frag=document.createDocumentFragment();
  for(let i=0;i<count;i++){const row=node(table?'tr':'div','apex-skeleton'+(table?'':' sk-market'));row.setAttribute('aria-hidden','true');
   const coin=node('div','sk-coin'),meta=node('div');meta.append(bar('sk-name'),bar('sk-meta'));coin.append(bar('sk-icon'),meta);
   const price=node('div');price.append(bar('sk-price'),bar('sk-sub'));
   if(table){for(const part of [coin,price,bar('sk-badge')]){const td=node('td');td.append(part);row.append(td);}}
   else{row.append(bar('sk-icon'),meta,price,bar('sk-badge'));}
   frag.append(row);
  }target.replaceChildren(frag);
 }
 function begin(target,{replace=false}={}){if(!target)return;target.setAttribute('aria-busy','true');target.classList.add('apex-pending');
  if(replace||!target.querySelector('[data-sym],.mrow,.pm-card,.opt-row')){skeleton(target);if(target.dataset)target.dataset.sig='';}
 }
 function end(target){if(!target)return;target.setAttribute('aria-busy','false');target.classList.remove('apex-pending');}
 function failure(target,message,retry){if(!target)return;end(target);if(target.querySelector('[data-sym]')){target.dataset.stale='true';return;}const box=node('div','apex-load-error');box.setAttribute('role','status');const text=node('p');text.textContent=message;box.append(text);
  if(retry){const button=node('button');button.type='button';button.textContent='إعادة المحاولة';button.addEventListener('click',retry);box.append(button);}
  if(target.tagName==='TBODY'){const row=node('tr'),cell=node('td');cell.colSpan=3;cell.append(box);row.append(cell);target.replaceChildren(row);}else target.replaceChildren(box);
 }
 function branch(target,render){if(!target)return;const serial=(states.get(target)||0)+1;states.set(target,serial);begin(target,{replace:true});
  // Two rendering frames let the skeleton paint while preparing a new branch.
  requestAnimationFrame(()=>requestAnimationFrame(()=>{if(states.get(target)!==serial)return;try{render();}finally{if(!target.querySelector('.apex-skeleton'))end(target);}}));
 }
 window.ApexLoading={begin,end,failure,branch,skeleton};
 // Same settings currency as the existing platform. Display only, never settlement.
 let rates=null,ratesAt=0,quotes=null,quotesAt=0,flight=null,timer=null;
 const ids={USDT:'tether',USDC:'usd-coin',FDUSD:'first-digital-usd',BUSD:'binance-usd',TUSD:'true-usd',BTC:'bitcoin',ETH:'ethereum',BNB:'binancecoin'};
 function currency(){try{const c=String(localStorage.getItem('apex_set_currency')||'USD').toUpperCase();return /^[A-Z]{3}$/.test(c)?c:'USD';}catch(_){return 'USD';}}
 function price(value,precision){const v=Number(value);if(!Number.isFinite(v)||v<=0)return '—';const d=Number.isInteger(precision)&&precision>=0&&precision<=12?precision:v>=1?2:v>=.01?4:v>=.0001?6:8;return v.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});}
 function fiat(value,quote='USDT'){const c=currency(),q=quote==='USD'?1:Date.now()-quotesAt<15*60000?quotes?.[quote]:null,r=c==='USD'?1:Date.now()-ratesAt<48*3600000?rates?.[c]:null;
  if(!(q>0)||!(r>0)||!(Number(value)>0))return '— '+c;return '≈ '+price(Number(value)*q*r)+' '+c;
 }
 function publish(){window.dispatchEvent(new Event('apex:display-currency'));}
 function refresh(){if(flight)return flight;flight=(async()=>{const results=await Promise.allSettled([
  fetch('https://open.er-api.com/v6/latest/USD',{credentials:'omit',signal:AbortSignal.timeout(10000)}),
  fetch('https://api.coingecko.com/api/v3/simple/price?ids='+Object.values(ids).join(',')+'&vs_currencies=usd&include_last_updated_at=true',{credentials:'omit',signal:AbortSignal.timeout(10000)})
 ]);for(let i=0;i<results.length;i++){try{const result=results[i];if(result.status!=='fulfilled'||!result.value.ok)continue;const d=await result.value.json();
  if(i===0&&d.result==='success'&&d.base_code==='USD'&&d.rates?.USD===1&&Date.now()-d.time_last_update_unix*1000<48*3600000){rates=d.rates;ratesAt=d.time_last_update_unix*1000;}
  if(i===1){const valid={};for(const [quote,id] of Object.entries(ids)){const p=d[id];if(Number.isFinite(p?.usd)&&p.usd>0&&Number.isFinite(p.last_updated_at)&&Date.now()-p.last_updated_at*1000<15*60000)valid[quote]=p.usd;}if(Object.keys(valid).length){quotes=valid;quotesAt=Date.now();}}
 }catch(_){/* Keep the last verified rates until their freshness limit. */}}publish();})().finally(()=>flight=null);return flight;}
 window.ApexDisplay={currency,price,fiat,refresh};
 window.addEventListener('storage',e=>{if(e.key==='apex_set_currency')publish();});
 function boot(){if(!document.getElementById('cmpBody'))return;refresh();timer=setInterval(()=>{if(!document.hidden)refresh();},300000);}
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
 window.addEventListener('pagehide',()=>clearInterval(timer));window.addEventListener('pageshow',e=>{if(e.persisted&&document.getElementById('cmpBody')){refresh();timer=setInterval(()=>{if(!document.hidden)refresh();},300000);}});
})();

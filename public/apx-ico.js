/* Real coin logos via the application's bounded, cached image endpoint. */
(function(){'use strict';const bound=new WeakSet();
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function symbol(c){return String(c||'').trim().toUpperCase();}function size(n){return Math.max(16,Math.min(128,Number(n)||32));}
function html(c,n){const s=symbol(c),z=size(n);if(!/^[A-Z0-9_-]{1,24}$/.test(s))return '<span class="apx-coin-fallback">?</span>';
return '<span class="apx-coin-icon" style="display:inline-flex;position:relative;flex:0 0 '+z+'px;width:'+z+'px;height:'+z+'px;border-radius:50%;align-items:center;justify-content:center;overflow:hidden;background:#263241;color:#fff;font:700 '+Math.round(z*.4)+'px Arial" title="'+esc(s)+'"><span aria-hidden="true">'+esc(s.slice(0,2))+'</span><img class="apx-real-coin" data-coin-symbol="'+esc(s)+'" src="/api/coin-icon/'+encodeURIComponent(s)+'" alt="'+esc(s)+'" loading="lazy" decoding="async" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#0b0e11;visibility:hidden"></span>';}
function bind(img){if(bound.has(img))return;bound.add(img);let tries=0;const good=()=>{img.style.visibility='visible';img.parentElement?.classList.remove('apx-logo-missing');};const bad=()=>{img.style.visibility='hidden';img.parentElement?.classList.add('apx-logo-missing');if(tries<2){const delay=tries++===0?6000:20000;setTimeout(()=>{if(img.isConnected)img.src='/api/coin-icon/'+encodeURIComponent(img.dataset.coinSymbol)+'?retry='+tries;},delay);}};
img.addEventListener('load',good);img.addEventListener('error',bad);if(img.complete){if(img.naturalWidth)good();else bad();}}
function scan(root){if(root.nodeType!==1&&root.nodeType!==9)return;if(root.matches?.('img.apx-real-coin'))bind(root);root.querySelectorAll?.('img.apx-real-coin').forEach(bind);}
function into(el,c,n){if(typeof el==='string')el=document.getElementById(el);if(!el)return;el.innerHTML=html(c,n);scan(el);}
window.APXICO={html,into,url:c=>'/api/coin-icon/'+encodeURIComponent(symbol(c))};
function boot(){scan(document);new MutationObserver(records=>{for(const r of records)r.addedNodes.forEach(scan);}).observe(document.documentElement,{childList:true,subtree:true});}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();

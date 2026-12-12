/* Name / volume sorting only: row content is rendered by the home market renderer. */
(function(){'use strict';let key='',direction=1;
 function decorate(){const body=document.getElementById('cmpBody');if(!body||typeof mktMap==='undefined')return;const rows=Array.from(body.querySelectorAll('tr[data-sym]'));
  if(key){rows.sort((a,b)=>(key==='name'?a.dataset.sym.localeCompare(b.dataset.sym):Number(mktMap[a.dataset.sym]?.v||0)-Number(mktMap[b.dataset.sym]?.v||0))*direction);rows.forEach(r=>body.append(r));}
  document.querySelectorAll('[data-market-sort]').forEach(b=>{const active=b.dataset.marketSort===key;b.classList.toggle('active',active);b.textContent=(b.dataset.marketSort==='name'?'الاسم':'الحجم')+(active?(direction>0?' ↑':' ↓'):' ↕');b.setAttribute('aria-label',b.textContent);});
 }
 if(typeof renderMarkets==='function'){const original=renderMarkets;window.renderMarkets=function(){original.apply(this,arguments);decorate();};}
 document.addEventListener('click',e=>{const b=e.target.closest?.('[data-market-sort]');if(!b)return;if(key===b.dataset.marketSort)direction*=-1;else{key=b.dataset.marketSort;direction=key==='name'?1:-1;}decorate();});decorate();
})();

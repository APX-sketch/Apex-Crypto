/* Apex Markets — شبكة المفضلة (شكل احترافي: كروت بعمودين) */
(function(){
'use strict';
if(typeof window.render!=='function')return;
var orig=window.render;
var CSS=''
 +'.fv-wrap{padding:12px 12px 0}'
 +'.fv-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}'
 +'.fv-card{position:relative;background:var(--panel,#141920);border:1px solid var(--border,#252d38);border-radius:16px;padding:12px 13px 12px;cursor:pointer;min-width:0;transition:border-color .15s,transform .12s}'
 +'.fv-card:active{transform:scale(.985);border-color:var(--gold2,#e0a615)}'
 +'.fv-top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}'
 +'.fv-pair{font-size:14.5px;font-weight:900;direction:ltr;text-align:left;letter-spacing:-.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}'
 +'.fv-pair span{font-weight:800;color:var(--muted,#8a94a3);margin-left:1px}'
 +'.fv-check{flex:none;width:22px;height:22px;border-radius:7px;display:grid;place-items:center;background:linear-gradient(135deg,var(--gold1,#f8d979),var(--gold2,#e0a615));border:1px solid transparent}'
 +'.fv-check svg{width:14px;height:14px;fill:none;stroke:#231a02;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}'
 +'.fv-name{font-size:11.5px;font-weight:700;color:var(--muted,#8a94a3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:8px}'
 +'.fv-bot{display:flex;align-items:center;justify-content:space-between;gap:6px}'
 +'.fv-px{font-size:14px;font-weight:900;direction:ltr;font-variant-numeric:tabular-nums;white-space:nowrap}'
 +'.fv-pc{font-size:11.5px;font-weight:800;direction:ltr;font-variant-numeric:tabular-nums;padding:3px 6px;border-radius:7px;white-space:nowrap}'
 +'.fv-pc.up{color:var(--green,#0ecb81);background:rgba(14,203,129,.12)}'
 +'.fv-pc.dn{color:var(--red,#f6465d);background:rgba(246,70,93,.12)}'
 +'.fv-acts{padding:14px 12px 6px;display:flex;flex-direction:column;gap:9px}'
 +'.fv-btn{width:100%;height:46px;border-radius:14px;border:0;font-family:inherit;font-size:13.5px;font-weight:900;cursor:pointer;background:linear-gradient(135deg,var(--gold1,#f8d979),var(--gold2,#e0a615));color:#231a02}'
 +'.fv-more{width:100%;height:44px;border-radius:14px;border:1px solid var(--border,#252d38);background:var(--panel,#141920);color:var(--gold2,#e0a615);font-family:inherit;font-size:13px;font-weight:900;cursor:pointer}'
 +'.fv-empty{padding:52px 22px 18px;text-align:center;color:var(--muted,#8a94a3)}'
 +'.fv-empty b{display:block;color:var(--txt,#eef2f6);font-size:15px;font-weight:900;margin-bottom:6px}'
 +'.fv-empty p{font-size:12.5px;line-height:1.8;font-weight:600}';
if(!document.getElementById('fvGridCss')){var st=document.createElement('style');st.id='fvGridCss';st.textContent=CSS;document.head.appendChild(st);}

function esc2(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c];});}
function pxText(r){try{return priceText(r,r.price);}catch(_){return String(r.price||0);}}
function nm(r){try{return coinName(r);}catch(_){return r.name||r.base||'';}}
function favRows(){try{return (ROWS||[]).filter(function(r){return FAVS.indexOf(r.sym)>=0;});}catch(_){return [];}}
function card(r){
  var p=Number(r.pct||0),up=p>=0;
  return '<div class="fv-card" data-sym="'+esc2(r.sym)+'" role="button" tabindex="0">'
    +'<div class="fv-top"><b class="fv-pair">'+esc2(r.base)+'<span>/'+esc2(r.quote)+'</span></b>'
    +'<span class="fv-check" data-remove="'+esc2(r.sym)+'" role="checkbox" aria-checked="true" aria-label="إزالة من المفضلة"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.2 4.2L19 7"/></svg></span></div>'
    +'<div class="fv-name">'+esc2(nm(r))+'</div>'
    +'<div class="fv-bot"><b class="fv-px">'+esc2(pxText(r))+'</b><span class="fv-pc '+(up?'up':'dn')+'">'+(up?'+':'')+p.toFixed(2)+'%</span></div></div>';
}
function renderFav(){
  var body=document.getElementById('mktBody');if(!body)return;
  try{if(typeof MARKETS_READY!=='undefined'&&!MARKETS_READY&&!MARKETS_FAILED){orig();return;}}catch(_){}
  if(typeof MARKETS_FAILED!=='undefined'&&MARKETS_FAILED)return orig();
  var rows=favRows();
  if(!rows.length){orig();return;}
  try{body.dataset.sig='favgrid:'+rows.map(function(r){return r.sym;}).join(',');}catch(_){}
  var q='';
  try{if(QSTR){var s=QSTR.toUpperCase();rows=rows.filter(function(r){return (r.sym+' '+r.base+' '+r.quote+' '+r.name).toUpperCase().indexOf(s)>=0;});}}catch(_){}
  if(!rows.length){body.innerHTML='<div class="fv-empty"><b>لا نتائج</b><p>جرّب كلمة بحث أخرى.</p></div>';return;}
  body.innerHTML='<div class="fv-wrap"><div class="fv-grid">'+rows.map(card).join('')+'</div></div>'
   +'<div class="fv-acts"><button type="button" class="fv-btn" data-fv-go="crypto">إضافة إلى المفضلة</button><button type="button" class="fv-more" data-fv-go="crypto">أضف أزواج أخرى</button></div>';
}
window.render=function(){
  try{if(typeof CAT!=='undefined'&&CAT==='fav'){renderFav();return;}}catch(_){}
  return orig.apply(this,arguments);
};
document.addEventListener('click',function(e){
  var t=e.target;if(!t||!t.closest)return;
  var rm=t.closest('.fv-check');
  if(rm){e.preventDefault();e.stopPropagation();
    var s=rm.getAttribute('data-remove'),F=window.ApexFavorites;
    try{if(F){if(typeof F.remove==='function')F.remove(s);else if(typeof F.toggle==='function')F.toggle(s);else if(typeof F.del==='function')F.del(s);}}catch(_){}
    setTimeout(function(){try{window.render();}catch(_){}},250);return;}
  var go=t.closest('[data-fv-go]');
  if(go){var c=document.querySelector('.cat[data-c="crypto"]');if(c)c.click();return;}
  var cd=t.closest('.fv-card');
  if(cd&&typeof CAT!=='undefined'&&CAT==='fav'){location.href='trading.html?symbol='+encodeURIComponent(cd.dataset.sym.toLowerCase());}
},true);
document.addEventListener('keydown',function(e){
  if(e.key!=='Enter'&&e.key!==' ')return;var cd=e.target&&e.target.closest?e.target.closest('.fv-card'):null;
  if(cd&&typeof CAT!=='undefined'&&CAT==='fav'){e.preventDefault();location.href='trading.html?symbol='+encodeURIComponent(cd.dataset.sym.toLowerCase());}
});
setInterval(function(){try{if(typeof CAT!=='undefined'&&CAT==='fav'&&!document.hidden&&document.querySelector('.fv-grid'))renderFav();}catch(_){}},2500);
})();

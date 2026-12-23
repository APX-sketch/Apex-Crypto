/* Apex Markets — المفضلة: 8 عملات مشهورة + APX آخر واحدة، كروت احترافية مع صور العملات */
(function(){
'use strict';
if(typeof window.render!=='function')return;
var orig=window.render;
var BASES=['BTC','ETH','BNB','SOL','XRP','DOGE','ADA','APX'];
var CSS=''
 +'.fv-wrap{padding:12px 12px 0}'
 +'.fv-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}'
 +'.fv-card{display:flex;align-items:center;justify-content:space-between;gap:10px;background:var(--panel,#141920);border:1px solid var(--border,#252d38);border-radius:14px;padding:12px 12px 12px;cursor:pointer;min-width:0;transition:border-color .15s,transform .12s}'
 +'.fv-card:active{transform:scale(.985);border-color:var(--gold2,#e0a615)}'
 +'.fv-info{flex:1;min-width:0;display:flex;flex-direction:column;align-items:flex-end;gap:5px}'
 +'.fv-l1{display:flex;align-items:center;gap:7px;min-width:0;direction:ltr}'
 +'.fv-lg{position:relative;flex:none;width:25px;height:25px;border-radius:50%;overflow:hidden;display:grid;place-items:center;background:var(--panel2,#1c232c)}'
 +'.fv-init{font-size:10px;font-weight:900;color:var(--muted,#8a94a3);line-height:1}'
 +'.fv-logo{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;border-radius:50%}'
 +'.fv-pair{font-size:14.5px;font-weight:900;direction:ltr;white-space:nowrap;letter-spacing:-.2px;overflow:hidden;text-overflow:ellipsis}'
 +'.fv-pair span{font-size:12px;font-weight:700;color:var(--muted,#8a94a3)}'
 +'.fv-pc{font-size:12px;font-weight:800;direction:ltr;font-variant-numeric:tabular-nums;padding:2px 7px;border-radius:7px}'
 +'.fv-pc.up{color:var(--green,#0ecb81);background:rgba(14,203,129,.12)}'
 +'.fv-pc.dn{color:var(--red,#f6465d);background:rgba(246,70,93,.12)}'
 +'.fv-pc.na{color:var(--muted,#8a94a3);background:var(--panel2,#1c232c)}'
 +'.fv-check{flex:none;width:22px;height:22px;border-radius:6px;display:grid;place-items:center;border:1.5px solid var(--border,#3a4451);background:var(--panel2,#1c232c);cursor:pointer}'
 +'.fv-check svg{width:14px;height:14px;fill:none;stroke:#231a02;stroke-width:2.8;stroke-linecap:round;stroke-linejoin:round;opacity:0}'
 +'.fv-check.on{background:linear-gradient(135deg,var(--gold1,#f8d979),var(--gold2,#e0a615));border-color:transparent}'
 +'.fv-check.on svg{opacity:1}'
 +'.fv-acts{padding:14px 12px 6px;display:flex;flex-direction:column;gap:9px}'
 +'.fv-btn{width:100%;height:48px;border-radius:14px;border:0;font-family:inherit;font-size:14px;font-weight:900;cursor:pointer;background:linear-gradient(135deg,var(--gold1,#f8d979),var(--gold2,#e0a615));color:#231a02}'
 +'.fv-more{width:46px;height:46px;border-radius:14px;border:0;background:none;color:var(--gold2,#e0a615);font-family:inherit;font-size:13.5px;font-weight:900;cursor:pointer}';
if(!document.getElementById('fvGridCss')){var st=document.createElement('style');st.id='fvGridCss';st.textContent=CSS;document.head.appendChild(st);}

function esc2(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c];});}
function rowFor(base){
  try{
    var rows=ROWS||[];
    var r=rows.find(function(x){return x.base===base&&x.quote==='USDT';})||rows.find(function(x){return x.base===base;});
    if(r)return r;
    if(base==='APX'&&window.APX&&APX.ticker){var t=APX.ticker()||{};return {base:'APX',quote:'USDT',sym:(APX.SYM||'APXUSDT'),price:Number(APX.live())||0,pct:Number(t.priceChangePercent)||0};}
  }catch(_){}
  return null;
}
function isFav(base){try{var r=rowFor(base);return !!(r&&FAVS&&FAVS.indexOf(r.sym)>=0);}catch(_){return false;}}
function logoFor(base){
  var init='<span class="fv-init">'+esc2(String(base).slice(0,1))+'</span>';
  if(base==='APX')return '<span class="fv-lg">'+init+'<img class="fv-logo" src="/icon.svg" alt="" loading="lazy" decoding="async" onerror="this.remove()"></span>';
  return '<span class="fv-lg">'+init+'<img class="fv-logo" src="/api/coin-logo/'+encodeURIComponent(base)+'" alt="" loading="lazy" decoding="async" onerror="this.remove()"></span>';
}
function pctHtml(base){
  var r=rowFor(base);if(!r)return '<span class="fv-pc na">--</span>';
  var p=Number(r.pct||0),up=p>=0;
  return '<span class="fv-pc '+(up?'up':'dn')+'">'+(up?'+':'')+p.toFixed(2)+'%</span>';
}
function card(base){
  return '<div class="fv-card" data-base="'+base+'" role="button" tabindex="0">'
   +'<div class="fv-info"><div class="fv-l1">'+logoFor(base)+'<b class="fv-pair">'+base+'<span>/USDT</span></b></div>'+pctHtml(base)+'</div>'
   +'<span class="fv-check'+(isFav(base)?' on':'')+'" data-fav="'+base+'" role="checkbox" aria-checked="'+(isFav(base)?'true':'false')+'" aria-label="مفضلة '+base+'"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.2 4.2L19 7"/></svg></span></div>';
}
function renderFav(){
  var body=document.getElementById('mktBody');if(!body)return;
  try{if(typeof MARKETS_FAILED!=='undefined'&&MARKETS_FAILED)return orig();}catch(_){}
  var bases=BASES.slice();
  try{if(typeof QSTR!=='undefined'&&QSTR){var s=QSTR.toUpperCase();bases=bases.filter(function(b){return (b+'').toUpperCase().indexOf(s)>=0||(b==='APX'&&'APEX'.indexOf(s)>=0);});}}catch(_){}
  try{body.dataset.sig='favgrid2:'+bases.join(',');}catch(_){}
  body.innerHTML='<div class="fv-wrap"><div class="fv-grid">'+bases.map(card).join('')+'</div></div>'
   +'<div class="fv-acts"><button type="button" class="fv-btn" data-fv-go="crypto">إضافة إلى المفضلة</button>'
   +'<div style="display:flex;justify-content:center"><button type="button" class="fv-more" data-fv-go="crypto">أضف أزواج أخرى</button></div></div>';
}
function refreshPct(){
  var grid=document.querySelector('.fv-grid');if(!grid)return;
  Array.prototype.forEach.call(grid.querySelectorAll('.fv-card'),function(c){
    var b=c.getAttribute('data-base'),el=c.querySelector('.fv-pc');if(!el)return;
    var r=rowFor(b);if(!r){el.className='fv-pc na';el.textContent='--';return;}
    var p=Number(r.pct||0),up=p>=0;
    el.className='fv-pc '+(up?'up':'dn');
    el.textContent=(up?'+':'')+p.toFixed(2)+'%';
  });
}
window.render=function(){
  try{if(typeof CAT!=='undefined'&&CAT==='fav'){renderFav();return;}}catch(_){}
  return orig.apply(this,arguments);
};
function toggleFav(base){
  var r=rowFor(base),sym=r&&r.sym;if(!sym)return;
  var F=window.ApexFavorites;if(!F)return;
  var on=isFav(base);
  try{
    if(on){if(typeof F.remove==='function')F.remove(sym);else if(typeof F.toggle==='function')F.toggle(sym);else if(typeof F.del==='function')F.del(sym);}
    else{if(typeof F.add==='function')F.add(sym);else if(typeof F.toggle==='function')F.toggle(sym);}
  }catch(_){}
  setTimeout(function(){try{window.render();}catch(_){}},250);
}
document.addEventListener('click',function(e){
  var t=e.target;if(!t||!t.closest)return;
  var chk=t.closest('.fv-check');
  if(chk){e.preventDefault();e.stopPropagation();toggleFav(chk.getAttribute('data-fav'));return;}
  var go=t.closest('[data-fv-go]');
  if(go){var c=document.querySelector('.cat[data-c="crypto"]');if(c)c.click();return;}
  var cd=t.closest('.fv-card');
  if(cd&&typeof CAT!=='undefined'&&CAT==='fav'){location.href='trading.html?symbol='+encodeURIComponent((cd.getAttribute('data-base')+'USDT').toLowerCase());}
},true);
document.addEventListener('keydown',function(e){
  if(e.key!=='Enter'&&e.key!==' ')return;
  var cd=e.target&&e.target.closest?e.target.closest('.fv-card'):null;
  if(cd&&typeof CAT!=='undefined'&&CAT==='fav'){e.preventDefault();location.href='trading.html?symbol='+encodeURIComponent((cd.getAttribute('data-base')+'USDT').toLowerCase());}
});
setInterval(function(){try{if(typeof CAT!=='undefined'&&CAT==='fav'&&!document.hidden&&document.querySelector('.fv-grid'))refreshPct();}catch(_){}},2500);
})();

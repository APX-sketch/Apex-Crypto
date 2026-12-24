/* Apex Markets — صور أسهم هونغ كونغ (تُجلب من /api/stock-logo/<رمز>.HK) */
(function(){
'use strict';
var doc=document;
var HK=/(\d{3,5})\.HK/i;
var CSS=''
 +'.hk-lg{position:relative;overflow:hidden;display:grid;place-items:center;padding:0!important}'
 +'.hk-lg img.hk-logo{width:100%;height:100%;object-fit:contain;display:block;border-radius:50%}'
 +'.hk-lg img.hk-logo[data-fail="1"]{display:none}'
 +'.hk-lg .hk-letter{font-weight:900;color:var(--muted,#8a94a3);font-size:12px;line-height:1}';
if(!doc.getElementById('hkLogoCss')){var st=doc.createElement('style');st.id='hkLogoCss';st.textContent=CSS;doc.head.appendChild(st);}
function norm(num){return ('0000'+num).slice(-4)+'.HK';}
function isRow(el){
  if(!el||el.nodeType!==1)return false;
  var cls=String(el.className&&el.className.baseVal!==undefined?el.className.baseVal:el.className||'');
  if(/row|card|item|asset|stock/i.test(cls))return true;
  if(el.hasAttribute&&(el.hasAttribute('data-sym')||el.hasAttribute('data-symbol')||el.hasAttribute('data-code')||el.hasAttribute('data-ticker')))return true;
  return el.tagName==='LI'||el.tagName==='A'||el.tagName==='BUTTON';
}
function findRow(tickEl){
  var cur=tickEl;
  for(var i=0;i<7&&cur&&cur!==doc.body;i++,cur=cur.parentElement){
    if(isRow(cur))return cur;
  }
  return tickEl.parentElement&&tickEl.parentElement.parentElement||tickEl.parentElement;
}
function findAvatar(row,tickEl,tickText){
  var cands=row.querySelectorAll('img,span,div,i,b,em,strong,p');
  for(var i=0;i<cands.length;i++){
    var e=cands[i];
    if(e===tickEl||e.contains(tickEl)||tickEl.contains(e))continue;
    if(e.tagName==='IMG')return e;
    if(e.children.length)continue;
    var t=(e.textContent||'').trim();
    if(!t)continue;
    if(/^[A-Za-z]{1,3}$/.test(t)&&t.toUpperCase()!==tickText)return e;
  }
  return null;
}
function applyOne(tickEl,sym){
  var row=findRow(tickEl);if(!row)return;
  if(row.querySelector('img.hk-logo'))return;
  var av=findAvatar(row,tickEl,sym);
  if(!av)return;
  if(av.tagName==='IMG'){
    if(/stock-logo|parqet|\.HK/i.test(av.getAttribute('src')||''))return;
    av.classList.add('hk-logo');
    av.setAttribute('data-fail','');
    av.onerror=function(){this.setAttribute('data-fail','1');};
    av.src='/api/stock-logo/'+sym;
    return;
  }
  var letter=(av.textContent||'').trim().slice(0,2);
  av.classList.add('hk-lg');
  av.setAttribute('data-hk',sym);
  av.innerHTML='<span class="hk-letter">'+letter+'</span><img class="hk-logo" alt="" loading="lazy" decoding="async" src="/api/stock-logo/'+sym+'">';
  var img=av.querySelector('img');
  img.onerror=function(){img.setAttribute('data-fail','1');};
}
function scan(){
  var body=doc.getElementById('mktBody');if(!body)return;
  var w=doc.createTreeWalker(body,NodeFilter.SHOW_TEXT,null),n,items=[];
  while(n=w.nextNode()){
    var v=(n.nodeValue||'').trim();
    if(!v)continue;
    var m=HK.exec(v);
    if(m&&n.parentElement)items.push({el:n.parentElement,sym:norm(m[1])});
  }
  for(var i=0;i<items.length;i++){try{applyOne(items[i].el,items[i].sym);}catch(_){}}
}
var tm=null;
function schedule(){if(tm)return;tm=setTimeout(function(){tm=null;try{scan();}catch(_){}},120);}
if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',schedule,{once:true});else schedule();
var body=doc.getElementById('mktBody');
if(body)try{new MutationObserver(schedule).observe(body,{childList:true,subtree:true});}catch(_){}
setInterval(function(){if(!doc.hidden)schedule();},1800);
})();

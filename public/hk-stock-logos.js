/* Apex Markets — صور أسهم هونغ كونغ (HK 00100 / 00100.HK) */
(function(){
'use strict';
var doc=document;
var CSS=''
 +'.hk-lg{position:relative;overflow:hidden;display:grid;place-items:center;padding:0!important}'
 +'.hk-lg img.hk-logo{width:100%;height:100%;object-fit:contain;display:block;border-radius:inherit}'
 +'.hk-lg img.hk-logo[data-fail="1"]{display:none}'
 +'.hk-lg .hk-letter{font-weight:900;font-size:12px;line-height:1}';
if(!doc.getElementById('hkLogoCss')){var st=doc.createElement('style');st.id='hkLogoCss';st.textContent=CSS;doc.head.appendChild(st);}
function code4(num){var n=parseInt(num,10);if(!isFinite(n)||n<=0)return '';return ('0000'+n).slice(-4)+'.HK';}
function isAvatar(el,tick){
  if(!el||el.nodeType!==1)return false;
  if(el.tagName==='IMG')return true;
  if(el.children.length>0)return false;
  var t=(el.textContent||'').trim();
  if(!t||t.toUpperCase()==='HK'||t===tick)return false;
  if(/^[A-Za-z]{1,3}$/.test(t))return true;
  return false;
}
function findAvatar(row,tick){
  var cands=row.querySelectorAll('img,span,div,i,b,em,strong,p');
  for(var i=0;i<cands.length;i++){var e=cands[i];if(isAvatar(e,tick))return e;}
  return null;
}
function findRow(el,tick){
  var cur=el;
  for(var i=0;i<8&&cur&&cur!==doc.body;i++,cur=cur.parentElement){
    var av=findAvatar(cur,tick);
    if(av&&cur.textContent&&cur.textContent.length<=200)return {row:cur,av:av};
  }
  return null;
}
function setSrc(img,sym,step){
  if(!img)return;
  var urls=['/api/stock-logo/'+sym,'https://assets.parqet.com/logos/symbol/'+sym,'https://financialmodelingprep.com/image-stock/'+sym+'.png'];
  var i=step||0;
  img.onerror=function(){if(i+1<urls.length){i++;img.src=urls[i];}else{img.setAttribute('data-fail','1');}};
  img.onload=function(){img.removeAttribute('data-fail');};
  img.src=urls[i];
}
function apply(hit,sym){
  var av=hit.av,row=hit.row;if(!av)return;
  if(av.getAttribute('data-hk')===sym)return;
  av.setAttribute('data-hk',sym);
  if(av.tagName==='IMG'){
    av.classList.add('hk-logo');av.setAttribute('data-hk-src','1');
    setSrc(av,sym,0);return;
  }
  var letter=(av.textContent||'').trim().slice(0,2);
  av.classList.add('hk-lg');
  av.innerHTML='<span class="hk-letter">'+letter+'</span><img class="hk-logo" alt="" loading="lazy" decoding="async">';
  setSrc(av.querySelector('img'),sym,0);
}
function scan(){
  var body=doc.getElementById('mktBody');if(!body)return;
  var seen=[],hits=[];
  /* 1) نص فيه رمز HK مثل: "HK 00100" أو "00100.HK" */
  var w=doc.createTreeWalker(body,NodeFilter.SHOW_TEXT,null),n;
  while(n=w.nextNode()){
    var v=(n.nodeValue||'').trim();if(!v)continue;
    var m=/(?:HK\s*0*(\d{1,5})|0*(\d{3,5})\s*\.?\s*HK)\b/i.exec(v);
    if(!m||!n.parentElement)continue;
    var code=m[1]||m[2],sym=code4(code);if(!sym)continue;
    if(seen.indexOf(sym)>=0&&seen.length>40)continue;
    var hit=findRow(n.parentElement,v);
    if(hit){seen.push(sym);hits.push({hit:hit,sym:sym});}
  }
  /* 2) شارة "HK" منفصلة + رقم داخل نفس الصف */
  var chips=body.querySelectorAll('span,div,small,b,i,em,strong');
  for(var i=0;i<chips.length;i++){
    var c=chips[i];if(c.children.length)continue;
    if((c.textContent||'').trim().toUpperCase()!=='HK')continue;
    var row=c.parentElement;
    for(var j=0;j<5&&row&&row!==body;j++,row=row.parentElement){
      var t=(row.textContent||'').replace(/\s+/g,' ');
      var mm=/(?:HK\s*)?0*(\d{4,5})\b/.exec(t);
      if(!mm)continue;
      var s2=code4(mm[1]);if(!s2)break;
      var av=findAvatar(row,'HK');if(av){hits.push({hit:{row:row,av:av},sym:s2});}
      break;
    }
  }
  for(var k=0;k<hits.length;k++){try{apply(hits[k].hit,hits[k].sym);}catch(_){}}
}
var tm=null;
function schedule(){if(tm)return;tm=setTimeout(function(){tm=null;try{scan();}catch(_){}},120);}
if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',schedule,{once:true});else schedule();
var body=doc.getElementById('mktBody');
if(body)try{new MutationObserver(schedule).observe(body,{childList:true,subtree:true,characterData:true});}catch(_){}
setInterval(function(){if(!doc.hidden)schedule();},1800);
})();

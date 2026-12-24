/* Apex — يخفي شارة المصدر (… · مباشر) وملاحظة الشبكات وأي ذكر لـ Binance قبل ما تظهر على الشاشة */
(function(){
'use strict';
var doc=document;
var SKIP={SCRIPT:1,STYLE:1,NOSCRIPT:1,TEMPLATE:1,TEXTAREA:1};
var LIVE=/(?:Binance|Apex|بينانس|بيانسس)?\s*[·•]\s*مباشر|مباشر\s*[·•]\s*(?:Binance|Apex|بينانس|بيانسس)?/;
var BIN=/Binance|بينانس|بيانسس/i;
var NOTE=/الشبكات/;
var NOTE2=/تُجلب|تتجلب|تلقائي/;
function inSkip(el){for(var e=el;e;e=e.parentElement){if(SKIP[e.tagName])return true;}return false;}
function labelOnly(el){
  var t=(el.textContent||'').replace(LIVE,'').replace(BIN,'').replace(/[·•\-\s()\u200f\u200e|]/g,'');
  return t.length===0;
}
function killText(node){
  if(!node||!node.parentElement)return;
  var v=node.nodeValue||'';if(!v)return;
  var el=node.parentElement;
  if(inSkip(el))return;
  if(LIVE.test(v)){
    var root=el;
    while(root.parentElement&&root.parentElement!==doc.body&&labelOnly(root.parentElement))root=root.parentElement;
    if(labelOnly(root))root.remove();
    else{node.nodeValue=v.replace(LIVE,'').replace(/^\s*[·•]\s*|\s*[·•]\s*$/,'');if(!(el.textContent||'').trim())el.remove();}
    return;
  }
  if(NOTE.test(v)&&NOTE2.test(v)){
    var r=el;
    for(var i=0;i<4&&r.parentElement&&r.parentElement!==doc.body;i++){
      var t=(r.parentElement.textContent||'').replace(/\s+/g,' ').trim();
      if(t.length<=160)r=r.parentElement;else break;
    }
    r.remove();
    return;
  }
  if(BIN.test(v)){
    var nv=v.replace(BIN,'').replace(/\s*[·•]\s*$/,'').trim();
    node.nodeValue=nv;
    if(!nv&&el.parentElement)el.remove();
  }
}
function scanTree(root){
  if(!root)return;
  if(root.nodeType===3){killText(root);return;}
  if(root.nodeType!==1&&root.nodeType!==9&&root.nodeType!==11)return;
  if(root.nodeType===1&&SKIP[root.tagName])return;
  var w=doc.createTreeWalker(root,NodeFilter.SHOW_TEXT,null),n;
  while(n=w.nextNode())killText(n);
}
function scanChips(){
  var boxes=[doc.getElementById('mkGrid'),doc.getElementById('netWrap')];
  for(var i=0;i<boxes.length;i++){
    var b=boxes[i];if(!b)continue;
    var list=b.querySelectorAll('span,div,b,small,em,strong,p');
    for(var j=0;j<list.length;j++){
      var e=list[j];if(e.children.length>1)continue;
      var tx=(e.textContent||'').trim();
      if(tx.length<=12&&/^(Apex|Binance|بينانس)$/i.test(tx))e.remove();
    }
  }
}
function fullScan(){try{scanTree(doc.body);scanChips();}catch(_){}}
var MO=window.MutationObserver;
if(MO){
  try{
    new MO(function(muts){
      for(var i=0;i<muts.length;i++){
        var m=muts[i];
        if(m.type==='characterData'){killText(m.target);}
        else{for(var j=0;j<m.addedNodes.length;j++)scanTree(m.addedNodes[j]);}
      }
    }).observe(doc.documentElement,{childList:true,subtree:true,characterData:true});
  }catch(_){}
}
if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',fullScan,{once:true});else fullScan();
setInterval(fullScan,1500);
})();

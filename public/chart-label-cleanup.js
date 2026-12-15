// Remove only the drawings/local-save STATUS strip, not drawing tools or chart legends.
(function(){
 'use strict';
 const clean=text=>String(text||'').replace(/[\u200e\u200f\u061c]/g,'').replace(/\s+/g,' ').trim();
 function isStatus(text){return text.length<=260&&/رسومات/.test(text)&&(/محفوظ\s*محلي/.test(text)||/الحفظ/.test(text));}
 function forbidden(node){return node.matches('html,body,head,script,style,canvas,svg,input,button,select,textarea')||node.querySelector('canvas,input,button,select,textarea,#chart,#volpane,#rsiPane,#chartTools');}
 function prune(){
  // These exact short labels may be inserted asynchronously by chart enhancements.
  const labels=Array.from(document.querySelectorAll('div,span,p,small,b,strong'));
  for(const el of labels){if(!el.isConnected)continue;const text=clean(el.textContent);if(!isStatus(text)||forbidden(el))continue;
   // Prefer the outermost short status-only container; never remove the chart wrapper.
   let target=el,parent=el.parentElement;
   while(parent&&!parent.matches('.chartwrap,.chartbox,#chart')&&isStatus(clean(parent.textContent))&&!forbidden(parent)){
    target=parent;parent=parent.parentElement;
   }
   target.remove();
  }
 }
 function start(){prune();let scheduled=false;
  const observer=new MutationObserver(records=>{if(!records.some(r=>r.type==='characterData'||r.addedNodes.length)||scheduled)return;
   scheduled=true;queueMicrotask(()=>{scheduled=false;prune();});
  });observer.observe(document.body,{childList:true,subtree:true,characterData:true});
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();

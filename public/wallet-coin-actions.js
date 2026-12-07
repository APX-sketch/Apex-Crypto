/* Wallet asset navigation only. No financial requests or local balance mutations. */
(function(){
 'use strict';
 const valid=c=>/^[A-Z0-9]{1,20}$/.test(c);
 const page=location.pathname.split('/').pop().toLowerCase();
 const params=new URLSearchParams(location.search);
 const requested=String(params.get('coin')||params.get('currency')||params.get('from')||'').trim().toUpperCase();
 if(page==='convert.html'){
  if(valid(requested)&&typeof render==='function'&&typeof fromC!=='undefined'){
   window.APEX_WALLET_SOURCE=requested;fromC=requested;
   if(toC===fromC)toC=fromC==='USDT'?'BTC':'USDT';
   if(typeof LIST!=='undefined'&&!LIST.some(x=>x.base===requested))LIST.push({base:requested,quote:'',usd:0,vol:0});
   render();
  }
  return;
 }
 if(page==='withdraw.html'){
  if(valid(requested)&&typeof pickCoin==='function'&&typeof CATALOG!=='undefined'){
   if(!CATALOG.includes(requested))CATALOG.push(requested);
   pickCoin(requested);
  }
  return;
 }
 if(page!=='wallet.html'||document.getElementById('walletCoinActions'))return;
 const style=document.createElement('style');style.textContent=`
 #balList .row[data-c],#ovList .row[data-c]{cursor:pointer}
 #balList .row[data-c]:focus-visible,#ovList .row[data-c]:focus-visible{outline:2px solid var(--gold2,#e0a615);outline-offset:-3px}
 #walletCoinActions{position:fixed;inset:0;z-index:1000;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,0,0,.64);padding:16px;box-sizing:border-box}
 #walletCoinActions[hidden]{display:none}
 #walletCoinActions .wca-card{width:100%;max-width:450px;background:var(--panel,#141920);border:1px solid var(--border,#252d38);border-radius:20px;padding:20px;padding-bottom:calc(20px + env(safe-area-inset-bottom));box-sizing:border-box;color:var(--txt,#eef2f6);direction:rtl;font-family:inherit}
 #walletCoinActions .wca-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}
 #walletCoinActions h2{margin:0;font-size:19px}
 #walletCoinActions .wca-close{background:var(--panel2,#1c232c);border:1px solid var(--border,#252d38);color:inherit;border-radius:10px;width:36px;height:36px;font-size:22px;cursor:pointer}
 #walletCoinActions p{color:var(--muted,#8a94a3);font-size:13px;line-height:1.7;margin:0 0 18px}
 #walletCoinActions a{display:block;text-align:center;padding:14px 12px;border-radius:12px;text-decoration:none;font-weight:800;font-size:15px;margin-top:10px}
 #walletCoinActions .wca-convert{background:linear-gradient(135deg,var(--gold1,#f8d979),var(--gold2,#e0a615));color:#231a02}
 #walletCoinActions .wca-withdraw{background:var(--panel2,#1c232c);border:1px solid var(--border,#252d38);color:var(--txt,#eef2f6)}
 `;document.head.append(style);
 const create=(tag,text,cls)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e};
 const overlay=create('div');overlay.id='walletCoinActions';overlay.hidden=true;
 const card=create('section',null,'wca-card');card.setAttribute('role','dialog');card.setAttribute('aria-modal','true');card.setAttribute('aria-labelledby','walletCoinActionsTitle');
 const head=create('div',null,'wca-head');const title=create('h2');title.id='walletCoinActionsTitle';
 const close=create('button','×','wca-close');close.type='button';close.setAttribute('aria-label','إغلاق');
 head.append(title,close);const note=create('p','اختَر تحويل العملة إلى عملة ثانية أو فتح صفحة سحبها. لن تُنفّذ أي عملية قبل تأكيدك.');
 const convert=create('a','تحويل إلى عملة ثانية','wca-convert');const withdraw=create('a','سحب العملة','wca-withdraw');
 card.append(head,note,convert,withdraw);overlay.append(card);document.body.append(overlay);
 let trigger=null,previousOverflow='';
 const hide=()=>{if(overlay.hidden)return;overlay.hidden=true;document.body.style.overflow=previousOverflow;if(trigger?.isConnected)trigger.focus()};
 const open=row=>{const coin=String(row.dataset.c||'').toUpperCase();if(!valid(coin))return;trigger=row;title.textContent=coin+' — خيارات العملة';convert.href='convert.html?from='+encodeURIComponent(coin);withdraw.href='withdraw.html?coin='+encodeURIComponent(coin);previousOverflow=document.body.style.overflow;overlay.hidden=false;document.body.style.overflow='hidden';convert.focus()};
 close.addEventListener('click',hide);overlay.addEventListener('click',e=>{if(e.target===overlay)hide()});
 document.addEventListener('click',e=>{const row=e.target.closest?.('#balList .row[data-c],#ovList .row[data-c]');if(row){e.preventDefault();open(row)}});
 document.addEventListener('keydown',e=>{
  if(!overlay.hidden){if(e.key==='Escape'){e.preventDefault();hide()}else if(e.key==='Tab'){const items=[close,convert,withdraw],i=items.indexOf(document.activeElement);if(e.shiftKey&&(i<=0)){e.preventDefault();withdraw.focus()}else if(!e.shiftKey&&(i===2||i<0)){e.preventDefault();close.focus()}}return}
  const row=e.target.closest?.('#balList .row[data-c],#ovList .row[data-c]');if(row&&(e.key==='Enter'||e.key===' ')){e.preventDefault();open(row)}
 });
 const decorate=root=>root.querySelectorAll('.row[data-c]').forEach(row=>{const coin=String(row.dataset.c||'').toUpperCase();if(valid(coin)){row.tabIndex=0;row.setAttribute('role','button');row.setAttribute('aria-haspopup','dialog');row.setAttribute('aria-label','خيارات '+coin+': تحويل أو سحب')}});
 for(const id of ['balList','ovList']){const root=document.getElementById(id);if(root){decorate(root);new MutationObserver(()=>decorate(root)).observe(root,{childList:true})}}
})();

'use strict';
(function(){
 // Only existing, explicitly named admin UI actions may run. Never eval data.
 const allowed={adminDelPost,adminRestorePost,approve,axPickHold,ban,banPermanent,banTemp,delUser,freeze,markHandled,openBal,openChat,openNotify,pickCoin,reject,restoreBackup,toggleLiq,unban,unfreeze,viewId};
 function args(text,target){const out=[];let i=0;
  while(i<text.length){while(/\s/.test(text[i]||'')&&i<text.length)i++;if(i>=text.length)break;
   if(text[i]==='"'||text[i]==="'"){const quote=text[i++];let value='',done=false;while(i<text.length){const c=text[i++];if(c===quote){done=true;break;}if(c==='\\'){const next=text[i++];if(next==='n')value+='\n';else if(next==='r')value+='\r';else if(next==='t')value+='\t';else if(next==='u'){const hex=text.slice(i,i+4);if(!/^[0-9a-f]{4}$/i.test(hex))throw Error('bad_arg');value+=String.fromCharCode(parseInt(hex,16));i+=4;}else value+=next;}else value+=c;}if(!done)throw Error('bad_arg');out.push(value);
   }else{const end=text.indexOf(',',i),part=text.slice(i,end<0?text.length:end).trim();if(part==='this')out.push(target);else if(/^-?\d+(\.\d+)?$/.test(part))out.push(Number(part));else if(part==='null')out.push(null);else throw Error('bad_arg');i=end<0?text.length:end;}
   while(i<text.length&&/\s/.test(text[i]))i++;if(i<text.length){if(text[i]!==',')throw Error('bad_arg');i++;}
  }return out;
 }
 document.addEventListener('click',event=>{const target=event.target.closest('[data-admin-click]');if(!target)return;const code=target.dataset.adminClick;
  const match=/^([A-Za-z_][A-Za-z0-9_]*)\((.*?)\)(?:;setTimeout\(loadReports,600\))?$/.exec(code);if(!match||!allowed[match[1]])return;
  try{allowed[match[1]](...args(match[2],target));if(code.endsWith(';setTimeout(loadReports,600)'))setTimeout(loadReports,600);}catch(_){toast('تعذّر تنفيذ الإجراء.');}
 });
})();

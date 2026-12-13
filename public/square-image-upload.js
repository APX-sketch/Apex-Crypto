/* Compress before upload. No image leaves this helper and no network request is made. */
(function(){'use strict';
 const LIMIT=96*1024,MAX_INPUT=30*1024*1024,MAX_PIXELS=50000000;
 const supported=/^image\/(jpeg|jpg|png|webp|gif|avif|bmp)$/i;
 async function compress(file){
  if(!(file instanceof Blob)||!supported.test(file.type))throw Error('unsupported_image');
  if(!file.size||file.size>MAX_INPUT)throw Error('image_too_large');
  let bitmap,url,canvas;try{
   if(typeof createImageBitmap==='function')bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
   else{url=URL.createObjectURL(file);bitmap=await new Promise((resolve,reject)=>{const im=new Image();im.addEventListener('load',()=>resolve(im),{once:true});im.addEventListener('error',()=>reject(Error('invalid_image')),{once:true});im.src=url;});}
   const w=bitmap.width||bitmap.naturalWidth,h=bitmap.height||bitmap.naturalHeight;
   if(!w||!h||w*h>MAX_PIXELS)throw Error('image_dimensions');
   canvas=document.createElement('canvas');const ctx=canvas.getContext('2d',{alpha:false});if(!ctx)throw Error('image_processor_unavailable');
   let best=null;
   for(const [side,quality] of [[960,.55],[800,.45],[640,.36],[480,.28],[360,.22],[240,.18]]){
    const scale=Math.min(1,side/w,side/h);canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
    ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    let blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',quality));
    if(!blob||blob.type!=='image/webp')blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    if(!blob||!/^image\/(webp|jpeg)$/.test(blob.type))throw Error('image_processor_unavailable');
    if(!best||blob.size<best.blob.size)best={blob,width:canvas.width,height:canvas.height};
    if(blob.size<=LIMIT)break;
   }
   if(!best||best.blob.size>LIMIT)throw Error('image_cannot_compact');
   const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.addEventListener('load',()=>resolve(reader.result),{once:true});reader.addEventListener('error',()=>reject(Error('read_failed')),{once:true});reader.readAsDataURL(best.blob);});
   return {data,bytes:best.blob.size,originalBytes:file.size,type:best.blob.type,width:best.width,height:best.height};
  }finally{if(canvas)canvas.width=canvas.height=1;bitmap?.close?.();if(url)URL.revokeObjectURL(url);}
 }
 function validate(data){const m=/^data:image\/(jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(data||''));if(!m||m[2].length%4!==0)return false;const padding=m[2].endsWith('==')?2:m[2].endsWith('=')?1:0;return m[2].length*3/4-padding<=LIMIT;}
 window.SquareImageUpload=Object.freeze({compress,validate,maxBytes:LIMIT,maxInputBytes:MAX_INPUT});
})();

// New uploads only. No identity fields, pixels or logs leave this process.
import sharp from 'sharp';
sharp.cache({memory:32,files:0,items:16});
sharp.concurrency(1);
const MAX_INPUT_BYTES=2100000,MAX_INPUT_PIXELS=24000000;
const profiles={document:{edge:2000,qualities:[84,80,76,72],target:450*1024},news:{edge:1200,qualities:[68,60,52,46],target:180*1024}};
let active=0;const queue=[];
async function reserve(){if(active<2){active++;return;}if(queue.length>=8)throw Error('image_processing_busy');await new Promise(resolve=>queue.push(resolve));}
function release(){const next=queue.shift();if(next)next();else active--;}
export async function compressUploadImage(value,kind='news'){
 const p=profiles[kind];if(!p)throw Error('unsupported_image_profile');
 if(typeof value!=='string'||value.length>2800000)throw Error('image_too_large');
 const match=/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
 if(!match||match[2].length%4!==0)throw Error('invalid_image');
 const input=Buffer.from(match[2],'base64');if(!input.length||input.length>MAX_INPUT_BYTES||input.toString('base64')!==match[2])throw Error('invalid_image');
 await reserve();
 try{
  const metadata=await sharp(input,{limitInputPixels:MAX_INPUT_PIXELS,failOn:'warning'}).metadata();
  if(!['jpeg','png','webp'].includes(metadata.format)||!metadata.width||!metadata.height||(metadata.pages||1)>1)throw Error('unsupported_image');
  // Already-compressed browser JPEGs are validated but not lossily encoded twice.
  if(metadata.format==='jpeg'&&Math.max(metadata.width,metadata.height)<=p.edge&&input.length<=p.target&&!metadata.exif&&!metadata.icc&&!metadata.xmp&&!metadata.iptc)return 'data:image/jpeg;base64,'+input.toString('base64');
  // Documents are not progressively downsized to chase a byte target: retain
  // the single 2000px bound and reject if the conservative quality floor fails.
  const edges=kind==='document'?[p.edge]:[p.edge,960,800];
  for(const edge of edges)for(const quality of p.qualities){
   const encoded=await sharp(input,{limitInputPixels:MAX_INPUT_PIXELS,failOn:'warning'}).rotate().resize({width:edge,height:edge,fit:'inside',withoutEnlargement:true}).flatten({background:'#ffffff'}).jpeg({quality,mozjpeg:true,chromaSubsampling:kind==='document'?'4:4:4':'4:2:0'}).toBuffer();
   if(encoded.length<=p.target)return 'data:image/jpeg;base64,'+encoded.toString('base64');
  }
  throw Error('image_exceeds_compressed_limit');
 }finally{release();}
}

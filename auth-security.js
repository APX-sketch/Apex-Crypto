import {createHash,randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
export function createAuthSecurity({pool,fetcher=fetch,env=process.env,now=Date.now}){
 const digest=s=>createHash('sha256').update(String(s)).digest('hex');
 const failure=(code,status=400)=>Object.assign(new Error(code),{publicCode:code,status});
 let schemaPromise;
 function ready(){if(!schemaPromise)schemaPromise=(async()=>{
  await pool.query('CREATE TABLE IF NOT EXISTS auth_request_limits (bucket CHAR(64) PRIMARY KEY, hits INT NOT NULL, expires_at BIGINT NOT NULL, INDEX auth_limit_exp(expires_at)) ENGINE=InnoDB');
  await pool.query('CREATE TABLE IF NOT EXISTS auth_captcha_used (token_hash CHAR(64) PRIMARY KEY, expires_at BIGINT NOT NULL, INDEX auth_captcha_exp(expires_at)) ENGINE=InnoDB');
  await pool.query('CREATE TABLE IF NOT EXISTS auth_face_capture (user_id INT PRIMARY KEY, image_cipher LONGTEXT NOT NULL, verification_status VARCHAR(40) NOT NULL, receipt_hash CHAR(64) NULL, consent_version VARCHAR(20) NOT NULL, captured_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, INDEX auth_face_exp(expires_at)) ENGINE=InnoDB');
 })().catch(e=>{schemaPromise=null;throw failure('auth_storage_unavailable',503);});return schemaPromise;}
 function config(){return {ok:true,siteKey:env.TURNSTILE_SITE_KEY||'',captchaConfigured:!!(env.TURNSTILE_SITE_KEY&&env.TURNSTILE_SECRET_KEY),faceCaptureEnabled:/^[a-f0-9]{64}$/i.test(env.FACE_CAPTURE_KEY||''),faceMode:env.FACE_VERIFY_URL&&env.FACE_VERIFY_TOKEN?'provider':'manual',faceConsentVersion:'face-1',otpInPage:false};}
 async function limit(scope,identity,max,windowMs){
  await ready();const t=now(),period=Math.floor(t/windowMs),bucket=digest(scope+'|'+identity+'|'+period),expires=t+windowMs*2;
  await pool.query('INSERT INTO auth_request_limits(bucket,hits,expires_at) VALUES (?,1,?) ON DUPLICATE KEY UPDATE hits=hits+1',[bucket,expires]);
  const [rows]=await pool.query('SELECT hits FROM auth_request_limits WHERE bucket=?',[bucket]);
  if(Number(rows[0]?.hits)>max)throw failure('auth_rate_limited',429);
 }
 function configuredHosts(){const hosts=new Set();for(const val of String(env.CAPTCHA_HOSTNAMES||'').split(',').filter(Boolean)){const s=val.trim().toLowerCase();if(/^[a-z0-9.-]+$/.test(s))hosts.add(s);}
  for(const val of [env.PUBLIC_BASE_URL,...String(env.ALLOWED_ORIGINS||'').split(',')].filter(Boolean)){try{hosts.add(new URL(val).hostname.toLowerCase());}catch(_){}}return hosts;}
 async function verifyCaptcha(req,action){
  if(!env.TURNSTILE_SECRET_KEY||!env.TURNSTILE_SITE_KEY||!configuredHosts().size)throw failure('captcha_not_configured',503);
  const token=req.body?.captchaToken;if(typeof token!=='string'||token.length<10||token.length>2048)throw failure('captcha_required');
  const remote=String(req.ip||req.socket?.remoteAddress||'unknown');
  await limit('captcha:'+action,remote,action==='register'?8:30,600000);
  await limit('global:'+action,'all',action==='register'?30:300,60000);
  await ready();
  const t=now();await pool.query('DELETE FROM auth_captcha_used WHERE expires_at < ? LIMIT 100',[t]);await pool.query('DELETE FROM auth_request_limits WHERE expires_at < ? LIMIT 100',[t]);await pool.query('DELETE FROM auth_face_capture WHERE expires_at < ? LIMIT 100',[t]);
  try{await pool.query('INSERT INTO auth_captcha_used(token_hash,expires_at) VALUES (?,?)',[digest(token),t+600000]);}catch(e){if(e.code==='ER_DUP_ENTRY')throw failure('captcha_replayed');throw failure('auth_storage_unavailable',503);}
  let response,data;try{response=await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),body:new URLSearchParams({secret:env.TURNSTILE_SECRET_KEY,response:token,remoteip:remote})});if(!response.ok)throw Error();data=await response.json();}catch(_){throw failure('captcha_service_unavailable',503);}
  if(data.success!==true||data.action!==action||!configuredHosts().has(String(data.hostname||'').toLowerCase()))throw failure('captcha_invalid');
  if(action==='register')await limit('registration-hour',remote,5,3600000);
 }
 const middleware=action=>async(req,res,next)=>{res.setHeader('Cache-Control','no-store');try{await verifyCaptcha(req,action);next();}catch(e){res.status(e.status||503).json({ok:false,error:e.publicCode||'auth_security_unavailable'});}};
 function imageData(v){if(typeof v!=='string'||v.length>400000)return false;const m=/^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(v);if(!m||m[1].length%4)return false;const b=Buffer.from(m[1],'base64');return b.length>=100&&b.length<=280000&&b[0]===255&&b[1]===216&&b[b.length-2]===255&&b[b.length-1]===217;}
 async function prepareFace(body,document){
  if(!config().faceCaptureEnabled)throw failure('face_storage_not_configured',503);
  if(body.faceConsent!==true||body.faceConsentVersion!=='face-1')throw failure('face_consent_required');
  if(!imageData(body.faceImage))throw failure('face_capture_required');
  let status='pending_manual_review',receipt='';
  if(env.FACE_VERIFY_URL||env.FACE_VERIFY_TOKEN){
   if(!env.FACE_VERIFY_URL||!env.FACE_VERIFY_TOKEN)throw failure('face_provider_not_configured',503);
   const url=new URL(env.FACE_VERIFY_URL);if(url.protocol!=='https:'||url.username||url.password)throw failure('face_provider_not_configured',503);
   const nonce=randomBytes(24).toString('hex');let reply;
   try{const r=await fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','Authorization':'Bearer '+env.FACE_VERIFY_TOKEN},body:JSON.stringify({nonce,documentImage:document,selfieImage:body.faceImage,consentVersion:'face-1'})});if(!r.ok)throw Error();reply=await r.json();}catch(_){throw failure('face_provider_unavailable',503);}
   // A single selfie does NOT establish liveness. Unverified/missing liveness stays pending.
   if(reply.nonce!==nonce)throw failure('face_provider_invalid',503);
   if(reply.match===false)throw failure('face_match_failed');
   if(reply.match===true&&reply.livenessVerified===true&&typeof reply.receiptId==='string'&&reply.receiptId.length>0&&reply.receiptId.length<200){status='provider_checked_pending_admin';receipt=digest(reply.receiptId);}
  }
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(env.FACE_CAPTURE_KEY,'hex'),iv);
  const encrypted=Buffer.concat([cipher.update(body.faceImage,'utf8'),cipher.final()]);
  return {image:JSON.stringify({v:1,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:encrypted.toString('base64')}),status,receipt};
 }
 async function storeFace(conn,uid,face){const t=now(),days=Math.max(1,Math.min(90,Number(env.FACE_RETENTION_DAYS)||30));await conn.query('INSERT INTO auth_face_capture(user_id,image_cipher,verification_status,receipt_hash,consent_version,captured_at,expires_at) VALUES (?,?,?,?,?,?,?)',[uid,face.image,face.status,face.receipt||null,'face-1',t,t+days*86400000]);}
 async function readFace(uid){await ready();const [rows]=await pool.query('SELECT * FROM auth_face_capture WHERE user_id=? AND expires_at>? LIMIT 1',[uid,now()]);const row=rows[0];if(!row)return null;if(!config().faceCaptureEnabled)throw failure('face_storage_not_configured',503);try{const v=JSON.parse(row.image_cipher),dec=createDecipheriv('aes-256-gcm',Buffer.from(env.FACE_CAPTURE_KEY,'hex'),Buffer.from(v.iv,'base64'));dec.setAuthTag(Buffer.from(v.tag,'base64'));const image=Buffer.concat([dec.update(Buffer.from(v.data,'base64')),dec.final()]).toString('utf8');return {image,status:row.verification_status,consentVersion:row.consent_version,capturedAt:Number(row.captured_at),expiresAt:Number(row.expires_at)};}catch(_){throw failure('face_decryption_failed',503);}}
 return {ready,config,middleware,verifyCaptcha,limit,prepareFace,storeFace,readFace};
}

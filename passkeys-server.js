// Real WebAuthn verification. Requires @simplewebauthn/server 13.x (Node >=20).
import { randomBytes, createHash } from 'node:crypto';
export function installPasskeyRoutes(app, deps) {
  const { pool, strictLimiter, requireUser, dbGetUserById, maybeExpireTempBan,
    maybeExpireFrozen, signUserToken, setSessionCookie, dbPublicUser } = deps;
  let schemaPromise, libraryPromise;
  function digest(s){return createHash('sha256').update(s).digest('hex');}
  function failure(code){const e=new Error(code);e.publicCode=code;return e;}
  async function ready(){
    if(!libraryPromise) libraryPromise=import('@simplewebauthn/server').catch(()=>{libraryPromise=null;throw failure('passkey_dependency_missing');});
    const lib=await libraryPromise;
    if(!schemaPromise) schemaPromise=(async()=>{
      await pool.query(`CREATE TABLE IF NOT EXISTS apx_passkeys (
        cred_hash CHAR(64) PRIMARY KEY, user_id VARCHAR(64) NOT NULL,
        cred_id TEXT NOT NULL, public_key TEXT NOT NULL, counter BIGINT UNSIGNED NOT NULL DEFAULT 0,
        transports TEXT NOT NULL, created_at BIGINT NOT NULL, INDEX apx_pk_user (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      await pool.query(`CREATE TABLE IF NOT EXISTS apx_passkey_challenges (
        ticket_hash CHAR(64) PRIMARY KEY, purpose VARCHAR(16) NOT NULL, user_id VARCHAR(64) NOT NULL,
        credential_hash CHAR(64) NOT NULL, challenge TEXT NOT NULL, expires_at BIGINT NOT NULL,
        INDEX apx_pk_exp (expires_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    })().catch(()=>{schemaPromise=null;throw failure('passkey_storage_unavailable');});
    await schemaPromise;return lib;
  }
  // Trust explicit configuration, never an arbitrary Host header as an RP/origin.
  function config(req){
    const norm=u=>String(u||'').trim().replace(/\/+$/,'');
    const configured=String(process.env.WEBAUTHN_ORIGIN||'').split(',').map(norm).filter(Boolean);
    const origin=norm(req.headers.origin);
    /* نطاقات مسموحة: WEBAUTHN_ORIGIN إن ضُبط، وإلا نطاق النشر الحقيقي
       (PUBLIC_BASE_URL أو RENDER_EXTERNAL_URL الذي يضبطه Render تلقائياً)
       + التطوير المحلي. هذا يمنع فشل البصمة بسبب نطاق مختلف عن الموقع المنشور. */
    const fallbacks=[process.env.PUBLIC_BASE_URL,process.env.RENDER_EXTERNAL_URL].map(norm).filter(Boolean);
    if(!fallbacks.length)fallbacks.push('https://apex-crypto-1.onrender.com');
    const allowed=configured.length?configured:fallbacks.concat(['http://localhost:3000','http://127.0.0.1:3000']);
    if(!allowed.includes(origin))throw failure('passkey_origin_invalid');
    const url=new URL(origin);
    if(url.protocol!=='https:'&&!['localhost','127.0.0.1'].includes(url.hostname))throw failure('passkey_https_required');
    const rpID=String(process.env.WEBAUTHN_RP_ID||url.hostname).trim();
    if(!(url.hostname===rpID||url.hostname.endsWith('.'+rpID)))throw failure('passkey_config_invalid');
    return {origin,rpID};
  }
  async function issue(purpose,uid,credentialHash,challenge){
    const ticket=randomBytes(32).toString('base64url');
    await pool.query('DELETE FROM apx_passkey_challenges WHERE expires_at < ?', [Date.now()]);
    // One outstanding ceremony per user and purpose, bounded storage.
    await pool.query('DELETE FROM apx_passkey_challenges WHERE user_id = ? AND purpose = ?', [String(uid),purpose]);
    await pool.query('INSERT INTO apx_passkey_challenges (ticket_hash,purpose,user_id,credential_hash,challenge,expires_at) VALUES (?,?,?,?,?,?)',
      [digest(ticket),purpose,String(uid),credentialHash||'',challenge,Date.now()+120000]);
    return ticket;
  }
  async function consume(ticket,purpose){
    if(typeof ticket!=='string'||!/^[-_a-zA-Z0-9]{43}$/.test(ticket))throw failure('passkey_challenge_invalid');
    const conn=await pool.getConnection();
    try{
      await conn.beginTransaction();
      const [rows]=await conn.query('SELECT * FROM apx_passkey_challenges WHERE ticket_hash = ? FOR UPDATE',[digest(ticket)]);
      await conn.query('DELETE FROM apx_passkey_challenges WHERE ticket_hash = ?',[digest(ticket)]);
      await conn.commit();const row=rows[0];
      if(!row||row.purpose!==purpose||Number(row.expires_at)<Date.now())throw failure('passkey_challenge_expired');
      return row;
    }catch(e){await conn.rollback().catch(()=>{});throw e;}finally{conn.release();}
  }
  function report(res,e){
    const code=e.publicCode||'passkey_verification_failed';
    const status=code.includes('missing')||code.includes('storage')?503:400;
    res.status(status).json({ok:false,error:code});
  }
  const handle=fn=>async(req,res)=>{res.setHeader('Cache-Control','no-store');try{await fn(req,res);}catch(e){report(res,e);}};
  app.post('/api/auth/passkeys/register/options',strictLimiter,requireUser,handle(async(req,res)=>{
    const cfg=config(req),lib=await ready(),uid=String(req.user.id);
    const [rows]=await pool.query('SELECT cred_id,transports FROM apx_passkeys WHERE user_id = ?',[uid]);
    if(rows.length>=10)throw failure('passkey_limit');
    const options=await lib.generateRegistrationOptions({
      rpName:'Apex',rpID:cfg.rpID,userID:new TextEncoder().encode(uid),
      userName:req.user.email||uid,userDisplayName:req.user.name||req.user.email||'Apex',
      attestationType:'none',timeout:60000,
      authenticatorSelection:{authenticatorAttachment:'platform',residentKey:'preferred',userVerification:'required'},
      excludeCredentials:rows.map(r=>({id:r.cred_id,transports:JSON.parse(r.transports||'[]')}))
    });
    const ticket=await issue('register',uid,'',options.challenge);res.json({ok:true,options,ticket});
  }));
  app.post('/api/auth/passkeys/register/verify',strictLimiter,requireUser,handle(async(req,res)=>{
    const cfg=config(req),lib=await ready(),row=await consume(req.body?.ticket,'register');
    if(row.user_id!==String(req.user.id))throw failure('passkey_challenge_invalid');
    const result=await lib.verifyRegistrationResponse({response:req.body?.credential,
      expectedChallenge:row.challenge,expectedOrigin:cfg.origin,expectedRPID:cfg.rpID,requireUserVerification:true});
    if(!result.verified||!result.registrationInfo)throw failure('passkey_verification_failed');
    const c=result.registrationInfo.credential;
    if(!c||!c.id||!c.publicKey)throw failure('passkey_verification_failed');
    await pool.query('INSERT INTO apx_passkeys (cred_hash,user_id,cred_id,public_key,counter,transports,created_at) VALUES (?,?,?,?,?,?,?)',
      [digest(c.id),row.user_id,c.id,Buffer.from(c.publicKey).toString('base64'),c.counter,JSON.stringify(c.transports||[]),Date.now()]);
    res.json({ok:true,credentialId:c.id,email:req.user.email||''});
  }));
  app.post('/api/auth/passkeys/login/options',strictLimiter,handle(async(req,res)=>{
    const cfg=config(req),lib=await ready(),id=String(req.body?.credentialId||'');
    if(id.length<8||id.length>2048)throw failure('passkey_not_found');
    const [rows]=await pool.query('SELECT * FROM apx_passkeys WHERE cred_hash = ?',[digest(id)]),row=rows[0];
    if(!row)throw failure('passkey_not_found');
    const options=await lib.generateAuthenticationOptions({rpID:cfg.rpID,timeout:60000,userVerification:'required',
      allowCredentials:[{id:row.cred_id,transports:JSON.parse(row.transports||'[]')}]});
    const ticket=await issue('login',row.user_id,row.cred_hash,options.challenge);res.json({ok:true,options,ticket});
  }));
  app.post('/api/auth/passkeys/login/verify',strictLimiter,handle(async(req,res)=>{
    const cfg=config(req),lib=await ready(),challenge=await consume(req.body?.ticket,'login');
    const [rows]=await pool.query('SELECT * FROM apx_passkeys WHERE cred_hash = ?',[challenge.credential_hash]),row=rows[0];
    if(!row||row.user_id!==challenge.user_id||req.body?.credential?.id!==row.cred_id)throw failure('passkey_not_found');
    const user=await dbGetUserById(row.user_id);if(!user)throw failure('passkey_not_found');
    await maybeExpireTempBan(user);await maybeExpireFrozen(user);
    if(user.status==='banned')throw failure('banned');
    if(Number(user.force_2fa))throw failure('otp_login_required');
    const result=await lib.verifyAuthenticationResponse({response:req.body.credential,expectedChallenge:challenge.challenge,
      expectedOrigin:cfg.origin,expectedRPID:cfg.rpID,requireUserVerification:true,
      credential:{id:row.cred_id,publicKey:new Uint8Array(Buffer.from(row.public_key,'base64')),
        counter:Number(row.counter),transports:JSON.parse(row.transports||'[]')}});
    if(!result.verified)throw failure('passkey_verification_failed');
    // Atomic compare-and-swap prevents concurrent replay with non-zero counters.
    const [update]=await pool.query('UPDATE apx_passkeys SET counter = ? WHERE cred_hash = ? AND counter = ?',
      [result.authenticationInfo.newCounter,row.cred_hash,row.counter]);
    if(!update.affectedRows)throw failure('passkey_verification_failed');
    await pool.query('UPDATE users SET last_seen = ? WHERE id = ?',[Date.now(),user.id]);
    const token=signUserToken(user.id);setSessionCookie(res,token);
    res.json({ok:true,token,status:user.status||'pending',user:dbPublicUser(user),biometric:true});
  }));
  app.post('/api/auth/passkeys/config',strictLimiter,requireUser,handle(async(req,res)=>{
    const cfg=config(req);await ready();res.json({ok:true,rpID:cfg.rpID,timeout:60000,userVerification:'required'});
  }));
  app.post('/api/auth/passkeys/status',strictLimiter,requireUser,handle(async(req,res)=>{
    config(req);await ready();const id=String(req.body?.credentialId||'');
    if(!id||id.length>2048)return res.json({ok:true,enabled:false});
    const [rows]=await pool.query('SELECT cred_id FROM apx_passkeys WHERE cred_hash = ? AND user_id = ?',[digest(id),String(req.user.id)]);
    res.json({ok:true,enabled:rows.length===1});
  }));
  app.post('/api/auth/passkeys/revoke',strictLimiter,requireUser,handle(async(req,res)=>{
    config(req);await ready();
    const id=String(req.body?.credentialId||'');if(id.length>2048)throw failure('passkey_not_found');
    await pool.query('DELETE FROM apx_passkeys WHERE cred_hash = ? AND user_id = ?',[digest(id),String(req.user.id)]);
    res.json({ok:true});
  }));
}

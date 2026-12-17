import { rateLimit } from 'express-rate-limit';
import { hash, token, passwordHash, passwordMatches } from './security.js';

export const hasAccountEmail=user=>[user.email,user.pending_email,user.google_email,user.apple_email].some(value=>typeof value==='string'&&value.trim());

export function normalizeEmail(value) {
  if(typeof value!=='string' || value.trim().length>254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value.trim()))throw Object.assign(new Error('Enter a valid recovery email address.'),{status:400});
  return value.trim().toLowerCase();
}
export function accountMailer({apiKey=process.env.RESEND_API_KEY,from=process.env.CHURP_EMAIL_FROM}={}) {
  if(!apiKey || !from)return null;
  return async({to,subject,text,html})=>{
    const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{authorization:`Bearer ${apiKey}`,'content-type':'application/json'},body:JSON.stringify({from,to:[to],subject,text,html}),signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw new Error('Email delivery failed. Check the email provider configuration.');
  };
}
export function installAccountSecurity({app,db,auth,session,transaction,publicUser,refreshUser,endSessions,appUrl,testing,mailer}){
  const one=(s,...a)=>db.prepare(s).get(...a),run=(s,...a)=>db.prepare(s).run(...a),fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
  const enabled=!!mailer;
  const tempLifetime=60*60000, changeLifetime=10*60000;
  db.exec(`CREATE TABLE IF NOT EXISTS temporary_passwords (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    phase TEXT NOT NULL CHECK(phase IN ('login','change'))
  )`);
  if(!one("SELECT 1 FROM pragma_table_info('temporary_passwords') WHERE name='original_secret'")){
    db.exec('ALTER TABLE temporary_passwords ADD COLUMN original_secret TEXT');
    run("UPDATE temporary_passwords SET original_secret=secret_hash WHERE phase='login'");
  }
  const limited=rateLimit({windowMs:15*60000,limit:testing?1000:8,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Please wait before trying account recovery again.'}});
  const signedLimit=rateLimit({windowMs:15*60000,limit:testing?1000:15,keyGenerator:req=>req.user.id,message:{error:'Please wait before changing account security again.'}});
  const validatePassword=value=>{if(typeof value!=='string' || value.length<8 || value.length>128)fail(400,'Use a password between 8 and 128 characters.');return value;};
  function record(value,kind){
    if(typeof value!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(value))fail(400,'This link is invalid or has expired. Request a new one.');
    const row=one('SELECT * FROM account_tokens WHERE token_hash=? AND kind=?',hash(value),kind);
    if(!row || row.expires_at<=Date.now())fail(400,'This link is invalid or has expired. Request a new one.');return row;
  }
  async function currentPassword(req){
    if(!req.user.password)fail(400,'This account uses Google Sign-in. Manage its password and recovery through Google.');
    if(typeof req.body.currentPassword!=='string' || req.body.currentPassword.length>128 || !await passwordMatches(req.body.currentPassword,req.user.password))fail(403,'Your current password is incorrect.');
    if(one('SELECT password FROM users WHERE id=?',req.user.id)?.password!==req.user.password)fail(409,'Account security changed. Sign in again.');
  }
  function recent(userId){return one('SELECT COUNT(*) AS n FROM account_tokens WHERE user_id=? AND created_at>?',userId,Date.now()-3600000).n;}
  async function send(user,email,kind){
    if(!enabled)fail(503,'Recovery email delivery is awaiting setup. You can still change your password while signed in.');
    if(recent(user.id)>=5)fail(429,'Please wait before requesting another email.');
    const value=token(),now=Date.now(),expires=now+(kind==='reset'?30*60000:24*3600000);
    run('DELETE FROM account_tokens WHERE expires_at<?',now-24*3600000);
    run('INSERT INTO account_tokens VALUES (?,?,?,?,?,?)',hash(value),user.id,kind,email,now,expires);
    const url=new URL('/',appUrl);url.searchParams.set(kind==='reset'?'reset_password':'verify_email',value);
    try{await mailer({to:email,...(kind==='verify'?{html:`<p>Verify this address to use it as your Churp recovery email.</p><p><a href="${url.href.replaceAll('&','&amp;').replaceAll('"','&quot;')}" style="display:inline-block;padding:10px 16px;background:#4b673b;color:white;border-radius:6px;text-decoration:none">Verify email</a></p><p>The link expires in 24 hours and can be used once. If you did not request it, ignore this email.</p>`}:{}),subject:kind==='reset'?'Reset your Churp password':'Verify your Churp recovery email',text:`${kind==='reset'?'Reset the password':'Verify the recovery email'} for your Churp account (${user.username}).\n\n${url.href}\n\nThis link expires in ${kind==='reset'?'30 minutes':'24 hours'} and can be used once. If you did not request it, ignore this email. Churp will never ask for your encryption recovery key.`});}
    catch(e){run('DELETE FROM account_tokens WHERE token_hash=?',hash(value));throw Object.assign(new Error('The email could not be sent. Please try again later.'),{status:503});}
  }
  async function stage(user,email,{keepPendingOnDeliveryFailure=false}={}){
    if(!enabled&&!keepPendingOnDeliveryFailure)fail(503,'Recovery email delivery is awaiting setup.');
    const normalized=normalizeEmail(email);
    if(one('SELECT 1 FROM users WHERE email=? AND id<>?',normalized,user.id))fail(409,'That email is already linked to another Churp account.');
    run('UPDATE users SET pending_email=? WHERE id=?',normalized,user.id);
    run("DELETE FROM account_tokens WHERE user_id=? AND kind='verify'",user.id);
    let verificationSent=false;
    if(enabled){
      try {
        await send(user,normalized,'verify');
        verificationSent=true;
      } catch(error) {
        if(!keepPendingOnDeliveryFailure||![429,503].includes(error.status))throw error;
      }
    }
    refreshUser(user.id);
    return {email:normalized,verificationSent};
  }
  app.post('/api/auth/forgot-password',limited,async(req,res)=>{
    if(!enabled)fail(503,'Recovery email delivery is awaiting setup. If you are signed in on another device, change your password in your profile.');
    const value=typeof req.body.account==='string'?req.body.account.trim().toLowerCase().slice(0,254):'';
    const user=one('SELECT * FROM users WHERE lower(username)=? OR email=?',value,value);
    if(user?.password && user.email && user.email_verified_at && recent(user.id)<5)void send(user,user.email,'reset').catch(()=>console.error('Password recovery email delivery failed.'));
    res.json({ok:true,message:'If this account has a verified recovery email, a reset link will arrive shortly. Google accounts should use Google account recovery.'});
  });
  app.post('/api/auth/reset-password',limited,async(req,res)=>{
    const entry=record(req.body.token,'reset'),user=one('SELECT * FROM users WHERE id=?',entry.user_id);
    if(!user?.password || user.email!==entry.email || !user.email_verified_at)fail(400,'This link is invalid or has expired. Request a new one.');
    const next=await passwordHash(validatePassword(req.body.password));
    transaction(()=>{record(req.body.token,'reset');const fresh=one('SELECT * FROM users WHERE id=?',user.id);if(fresh.password!==user.password || fresh.email!==entry.email)fail(409,'Account security changed. Request a new reset link.');run('UPDATE users SET password=? WHERE id=?',next,user.id);run('DELETE FROM temporary_passwords WHERE user_id=?',user.id);run('DELETE FROM sessions WHERE user_id=?',user.id);run('DELETE FROM account_tokens WHERE user_id=?',user.id);});
    endSessions(user.id);res.clearCookie('gatherly_session',{path:'/'});res.json({ok:true});
  });
  app.post('/api/auth/verify-email',limited,(req,res)=>{
    const entry=record(req.body.token,'verify');
    transaction(()=>{const user=one('SELECT * FROM users WHERE id=?',entry.user_id);if(!user || user.pending_email!==entry.email)fail(400,'This link is invalid or has expired. Request a new one.');if(one('SELECT 1 FROM users WHERE email=? AND id<>?',entry.email,user.id))fail(409,'That email is already linked to another Churp account.');run('UPDATE users SET email=?,email_verified_at=?,pending_email=NULL WHERE id=?',entry.email,Date.now(),user.id);run('DELETE FROM account_tokens WHERE user_id=?',user.id);});
    refreshUser(entry.user_id);res.json({ok:true});
  });
  app.post('/api/me/password',auth,signedLimit,async(req,res)=>{
    await currentPassword(req);const next=await passwordHash(validatePassword(req.body.password));
    transaction(()=>{if(one('SELECT password FROM users WHERE id=?',req.user.id).password!==req.user.password)fail(409,'Your password changed. Sign in again.');run('UPDATE users SET password=? WHERE id=?',next,req.user.id);run('DELETE FROM temporary_passwords WHERE user_id=?',req.user.id);run('DELETE FROM sessions WHERE user_id=?',req.user.id);run('DELETE FROM account_tokens WHERE user_id=?',req.user.id);});
    endSessions(req.user.id);res.json({user:session(res,one('SELECT * FROM users WHERE id=?',req.user.id))});
  });
  app.post('/api/me/recovery-email',auth,signedLimit,async(req,res)=>{
    await currentPassword(req);await stage(req.user,req.body.email);res.json({user:publicUser(one('SELECT * FROM users WHERE id=?',req.user.id)),message:'Check your inbox to verify this recovery email.'});
  });
  app.delete('/api/me/recovery-email',auth,signedLimit,async(req,res)=>{
    await currentPassword(req);transaction(()=>{run('UPDATE users SET email=NULL,email_verified_at=NULL,pending_email=NULL WHERE id=?',req.user.id);run('DELETE FROM account_tokens WHERE user_id=?',req.user.id);});refreshUser(req.user.id);res.json({user:publicUser(one('SELECT * FROM users WHERE id=?',req.user.id))});
  });
  function temporaryMatches(password,secret){
    if(!secret)return false;
    return secret.includes(':')?passwordMatches(password,secret):hash(password)===secret;
  }
  async function claimTemporaryPassword(user,password){
    if(!user||user.deleted_at)return null;
    const candidate=one("SELECT secret_hash FROM temporary_passwords WHERE user_id=? AND phase='login' AND expires_at>?",user.id,Date.now());
    if(!candidate||!await temporaryMatches(password,candidate.secret_hash))return null;
    const changeToken=token(),now=Date.now();
    const claimed=run(`UPDATE temporary_passwords SET secret_hash=?,expires_at=?,phase='change'
      WHERE user_id=? AND secret_hash=? AND phase='login' AND expires_at>?
        AND EXISTS(SELECT 1 FROM users WHERE id=? AND deleted_at IS NULL)`,
      hash(changeToken),now+changeLifetime,user.id,candidate.secret_hash,now,user.id);
    return claimed.changes?changeToken:null;
  }
  app.post('/api/auth/temporary-password',limited,async(req,res)=>{
    const value=req.body.token;
    if(typeof value!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(value))fail(400,'This password change has expired. Ask for a new temporary password.');
    const digest=hash(value);
    const find=()=>one(`SELECT u.id,t.original_secret FROM temporary_passwords t JOIN users u ON u.id=t.user_id
      WHERE t.secret_hash=? AND t.phase='change' AND t.expires_at>? AND u.deleted_at IS NULL`,digest,Date.now());
    const initial=find();
    if(!initial)fail(400,'This password change has expired. Ask for a new temporary password.');
    const password=validatePassword(req.body.password);
    if(await temporaryMatches(password,initial.original_secret)||(!initial.original_secret&&/^Churp-[A-Za-z0-9_-]{24}$/.test(password))){
      fail(400,'Choose a password different from the temporary password.');
    }
    const next=await passwordHash(password);
    const user=transaction(()=>{
      const account=find();
      if(!account)fail(400,'This password change has expired. Ask for a new temporary password.');
      run('UPDATE users SET password=? WHERE id=?',next,account.id);
      run('DELETE FROM temporary_passwords WHERE user_id=?',account.id);
      run('DELETE FROM sessions WHERE user_id=?',account.id);
      run("DELETE FROM account_tokens WHERE user_id=? AND kind='reset'",account.id);
      return account;
    });
    endSessions(user.id);
    res.set('Cache-Control','no-store').json({user:session(res,user)});
  });
  function adminPasswordReset(isPlatformAdmin){
    db.exec(`CREATE TABLE IF NOT EXISTS admin_password_reset_audit(
      admin_id TEXT NOT NULL, user_id TEXT NOT NULL, requested_at INTEGER NOT NULL
    )`);
    const platformOnly=(req,res,next)=>{
      if(!isPlatformAdmin(req.user.id))return res.status(403).json({error:'Churp platform admin access is required.'});
      next();
    };
    app.patch('/api/admin/users/:id/recovery-email',platformOnly,signedLimit,async(req,res)=>{
      const user=one('SELECT * FROM users WHERE id=? AND deleted_at IS NULL',req.params.id);
      if(!user)fail(404,'This account is no longer available.');
      if(isPlatformAdmin(user.id))fail(409,'Platform admins can set up their own recovery email in Account settings.');
      if(user.email)fail(409,'This account already has a recovery email.');
      const result=await stage(user,req.body.email,{keepPendingOnDeliveryFailure:true});
      res.json({ok:true,...result});
    });
    app.post('/api/admin/users/:id/temporary-password',platformOnly,signedLimit,async(req,res)=>{
      const user=one('SELECT id,password FROM users WHERE id=? AND deleted_at IS NULL',req.params.id);
      if(!user)fail(404,'This account is no longer available.');
      const temporaryPassword=req.body.password===undefined?'Churp-'+token().slice(0,24):validatePassword(req.body.password);
      if(user.password&&await passwordMatches(temporaryPassword,user.password))fail(400,'Choose a temporary password different from the current password.');
      const secret=await passwordHash(temporaryPassword),expiresAt=Date.now()+tempLifetime;
      transaction(()=>{
        if(!isPlatformAdmin(req.user.id))fail(403,'Churp platform admin access is required.');
        const fresh=one('SELECT password FROM users WHERE id=? AND deleted_at IS NULL',user.id);
        if(!fresh||fresh.password!==user.password)fail(409,'The account changed. Try again.');
        run(`INSERT INTO temporary_passwords(user_id,secret_hash,expires_at,phase,original_secret)
          VALUES (?,?,?,'login',?) ON CONFLICT(user_id) DO UPDATE SET
          secret_hash=excluded.secret_hash,expires_at=excluded.expires_at,phase=excluded.phase,original_secret=excluded.original_secret`,
          user.id,secret,expiresAt,secret);
        run('INSERT INTO admin_password_reset_audit VALUES (?,?,?)',req.user.id,user.id,Date.now());
      });
      res.set('Cache-Control','no-store').json({temporaryPassword,expiresAt});
    });
    app.post('/api/admin/users/:id/password-reset', platformOnly, signedLimit, async(req,res)=>{
      const user=one('SELECT * FROM users WHERE id=? AND deleted_at IS NULL',req.params.id);
      if(!user?.password || !user.email || !user.email_verified_at)fail(409,'This account needs a verified recovery email and a Churp password.');
      await send(user,user.email,'reset');
      run('INSERT INTO admin_password_reset_audit VALUES (?,?,?)',req.user.id,user.id,Date.now());
      res.json({ok:true});
    });
  }
  return {enabled,stage,adminPasswordReset,claimTemporaryPassword};
}

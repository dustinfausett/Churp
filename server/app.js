import {accountSuspensions} from './account-suspensions.js';
import {accountDisplayName,profileNames,treeDisplayName,validateTreeName} from './profile-names.js';
import {installSupport} from './support.js';
import {installAdminTrees} from './admin-trees.js';
import {installAdminOverview} from './admin-overview.js';
import { nestAudience } from './nest-history.js';
import { installCalendars, verifyCalendarVault } from './calendars.js';
import {installNativePush,nativePushProviders} from './native-push.js';
import {installNativeAuth} from './native-auth.js';
import {mobileOrigins} from '../shared/mobile.js';
import {installReports} from './reports.js';
import {AsyncLocalStorage} from 'node:async_hooks';
import {installAccountDeletion} from './account-deletion.js';
import {normalizeUsername} from '../shared/usernames.js';
import {createPushNotifications} from './push-notifications.js';
import {previewText} from '../shared/notification-previews.js';
import {installReactions} from './reactions.js';
import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import webPush from 'web-push';
import {createBadges} from './badges.js';
import { appleProvider, installAppleAuth } from './apple-auth.js';
import { installGoogleAuth } from './google-auth.js';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readSync, closeSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { openDatabase } from './database.js';
import { token, hash, passwordHash, passwordMatches } from './security.js';
import { installEncryption } from './encryption.js';
import { installWebsite } from './website.js';
import { installPolls } from './polls.js';
import { installRsvps } from './rsvps.js';
import {installDocuments} from './documents.js';
import {parseDocument} from '../shared/documents.js';
import { installAssignments } from './assignments.js';
import { installAccountSecurity,accountMailer,normalizeEmail,hasAccountEmail } from './account-security.js';
import { parseRsvp, deadline } from '../shared/rsvps.js';
import { parsePoll } from '../shared/polls.js';
import {cleanMessageBody} from '../shared/bird-words.js';
import { BIRDS, getBird, birdIsAvailable, birdIsVisible, seasonalLabel } from '../shared/birds.js';
import { getAvatar } from '../shared/avatars.js';
import { installInvitations } from './invitations.js';
import { installContacts } from './contacts.js';
import {installRecipientScopes} from './recipient-scopes.js';
import { installPrivateMessages } from './private-messages.js';
import {installSms} from './sms.js';
import {smsConfiguration} from './sms-provider.js';
import {installPhoneDrafts} from './phone-drafts.js';
import {installScheduling} from './scheduling.js';
import { installFamily } from './family.js';
import { birthDate } from '../shared/family.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const SESSION_AGE = 30 * 86400 * 1000;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
function normalizedDeadline(value) { try { return deadline(value); } catch (error) { fail(400,error.message); } }
function text(value, label, max = 80) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400, `${label} must be between 1 and ${max} characters.`);
  return value.trim();
}
function description(value = '') {
  if (typeof value !== 'string' || value.length > 500) fail(400, 'Descriptions can contain up to 500 characters.');
  return value.trim();
}
function boolean(value, name) {
  if (typeof value !== 'boolean') fail(400, `${name} must be true or false.`);
  return Number(value);
}

export function createApp(options = {}) {
  const dataDir = resolve(options.dataDir || process.env.DATA_DIR || '.data');
  if(existsSync(join(dataDir,'restore-review-required.json')))throw new Error('This restored snapshot needs review before startup. Read docs/BACKUPS.md and reconcile later deletions and permissions.');
  const uploadDir = join(dataDir, 'uploads');
  mkdirSync(uploadDir, { recursive: true });
  const db = openDatabase(options.database || join(dataDir, 'gatherly.sqlite'));
  try { verifyCalendarVault(db,dataDir); } catch(error) { db.close(); throw error; }
  const suspensions=accountSuspensions(db,dataDir);
  const app = express();
  // Plaintext transport exists only for explicit legacy test fixtures. The
  // production entry point, including a caller passing false, always encrypts.
  const encryptionRequired = !(options.testing === true && options.encryptionRequired === false && !(options.production ?? (process.env.NODE_ENV === 'production')));
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY ?? '0';
  if (!/^\d+$/.test(String(trustProxy)) || Number(trustProxy) > 10) throw new Error('TRUST_PROXY must be a proxy hop count between 0 and 10.');
  app.set('trust proxy', Number(trustProxy));
  const apple = options.testing && options.appleProvider ? options.appleProvider : appleProvider();
  const googleClientId = options.googleClientId ?? process.env.GOOGLE_CLIENT_ID;
  const appUrl = options.appUrl || process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`;
  const production = options.production ?? process.env.NODE_ENV === 'production';
  const vapidPublic = process.env.VAPID_PUBLIC_KEY;
  const vapidPrivate = process.env.VAPID_PRIVATE_KEY;
  const pushEnabled = options.pushEnabled ?? !!(vapidPublic && vapidPrivate && process.env.VAPID_SUBJECT);
  if (pushEnabled && !(options.testing&&options.pushSender)) webPush.setVapidDetails(process.env.VAPID_SUBJECT, vapidPublic, vapidPrivate);
  const streams = new Map(),requestContext=new AsyncLocalStorage(),syncEpoch=randomUUID(),syncRevisions=new Map();let globalSyncRevision=token();
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const birdNow=()=>options.testing&&options.birdNow?options.birdNow():new Date();
  const earnedBirds=userId=>all('SELECT bird_id FROM bird_unlocks WHERE user_id=?',userId).map(b=>b.bird_id);
  const birdAvailable=(bird,userId)=>birdIsAvailable(bird,birdNow(),bird?.secret&&userId?earnedBirds(userId):[]);
  const activeBird=(id,userId)=>birdAvailable(getBird(id),userId)?id:'blue';
  const unlockedBirds = userId => {
    const earned = new Set(all('SELECT bird_id FROM bird_unlocks WHERE user_id=?', userId).map(b => b.bird_id));
    return BIRDS.filter(b => birdAvailable(b,userId)&&(b.free || earned.has(b.id))).map(b => b.id);
  };
  let family,reports,calendars;
  const publicUser = u => ({ family:family?.summary(u.id),reports:reports?.summary(u.id), has_password:!!u.password,has_google:!!u.google_id,has_apple:!!u.apple_id,google_email:u.google_email || null,recovery_email:u.email || null,recovery_email_verified:!!u.email_verified_at,pending_recovery_email:u.pending_email || null,account_email_present:hasAccountEmail(u),notification_previews:!!u.notification_previews,id: u.id, username: u.username, name: accountDisplayName(u), first_name:u.first_name, last_name:u.last_name, display_name:u.first_name?u.display_name:u.display_name??u.name, tree_display_names:Object.fromEntries(all('SELECT community_id,display_name FROM tree_display_names WHERE user_id=?',u.id).map(row=>[row.community_id,row.display_name])), avatar_id: u.avatar_id,
    pet_animations:!!u.pet_animations, bird_id: activeBird(u.bird_id,u.id), visible_birds:BIRDS.filter(b=>birdIsVisible(b,birdNow(),b.secret?earnedBirds(u.id):[])).map(b=>b.id), bird_seasons:Object.fromEntries(BIRDS.filter(b=>b.seasonal).map(b=>[b.id,seasonalLabel(b,birdNow())])), avatar_choice:u.avatar_choice, avatar_style: u.avatar_style, unlocked_birds: unlockedBirds(u.id), last_community_id: u.last_community_id });
  const transaction = fn => {
    const requester=requestContext.getStore()?.user;if(requester&&one('SELECT deleted_at FROM users WHERE id=?',requester.id)?.deleted_at)fail(401,'This account is no longer available.');
    db.exec('BEGIN');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  function refreshUser(userId) {
    syncRevisions.set(userId,(syncRevisions.get(userId)||0)+1);
    for (const res of streams.get(userId) || []) if(!res.writableEnded&&!res.destroyed)res.write('event: refresh\ndata: {}\n\n');
  }
  function refresh(communityId) {
    if(!communityId)globalSyncRevision=token();
    const users = communityId ? all('SELECT user_id FROM community_members WHERE community_id=?', communityId).map(x => x.user_id) : [...streams.keys()];
    for (const id of users) refreshUser(id);
  }
  const community = id => one('SELECT * FROM communities WHERE id=? AND archived_at IS NULL', id) || fail(404, 'Tree not found.');
  function membership(userId, communityId) {
    return one('SELECT m.* FROM community_members m JOIN communities c ON c.id=m.community_id WHERE m.user_id=? AND m.community_id=? AND c.archived_at IS NULL', userId, communityId) || fail(403, 'You are not a member of this Tree.');
  }
  function communityAdmin(userId, id) {
    return ['owner', 'admin'].includes(membership(userId, id).role);
  }
  function sub(id) { return one('SELECT s.* FROM subcommunities s JOIN communities c ON c.id=s.community_id WHERE s.id=? AND c.archived_at IS NULL', id) || fail(404, 'Branch not found.'); }
  function group(id) {
    return one('SELECT g.* FROM groups g JOIN communities c ON c.id=g.community_id WHERE g.id=? AND c.archived_at IS NULL', id) || fail(404, 'Nest not found.');
  }
  function subAdmin(userId, s) {
    return communityAdmin(userId, s.community_id) || !!one("SELECT 1 FROM scoped_admins WHERE user_id=? AND scope_type='subcommunity' AND scope_id=?", userId, s.id);
  }
  function groupAdmin(userId, g) {
    return communityAdmin(userId, g.community_id) || (g.subcommunity_id && subAdmin(userId, sub(g.subcommunity_id))) || !!one("SELECT 1 FROM scoped_admins WHERE user_id=? AND scope_type='group' AND scope_id=?", userId, g.id);
  }
  const joined = (userId, id) => one('SELECT * FROM group_members WHERE user_id=? AND group_id=?', userId, id);
  function visibleCircle(userId, id) {
    const g = group(id);
    membership(userId, g.community_id);
    if (g.private && !joined(userId, id) && !groupAdmin(userId, g)) fail(404, 'Nest not found.');
    return g;
  }
  function avatar(userId, id) {
    if (id === null) return null;
    const f = one('SELECT * FROM files WHERE id=? AND user_id=?', id, userId);
    if (!f || !imageTypes.has(f.mime)) fail(400, 'Choose an uploaded PNG, JPEG, GIF, or WebP image.');
    return f.id;
  }
  function session(res, user) {
    user=one('SELECT * FROM users WHERE id=?',user.id);if(!user||user.deleted_at)fail(401,'This account is no longer available.');
    suspensions.assertAllowed(user.id);
    const value = token();
    run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
    run('INSERT INTO sessions VALUES (?,?,?)', hash(value), user.id, Date.now() + SESSION_AGE);
    res.cookie('gatherly_session', value, { httpOnly: true, sameSite: 'lax', secure: production, maxAge: SESSION_AGE, path: '/' });
    return publicUser(user);
  }
  function auth(req, res, next) {
    const value = req.cookies.gatherly_session;
    const record = typeof value === 'string' && one('SELECT u.*,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?', hash(value));
    if (!record || record.deleted_at || record.expires_at < Date.now()) return res.status(401).json({ error: 'Please sign in to continue.' });
    suspensions.assertAllowed(record.id);
    const name=accountDisplayName(record);
    if(name!==record.name){run('UPDATE users SET name=? WHERE id=?',name,record.id);record.name=name;}
    req.user = record;
    next();
  }

  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: production ? {
    directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'", 'https://accounts.google.com'],
      frameSrc: ['https://accounts.google.com'], connectSrc: ["'self'", 'https://accounts.google.com'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://accounts.google.com'],
      imgSrc: ["'self'", 'data:', 'blob:'], upgradeInsecureRequests: null,
    },
  } : false, crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' }, strictTransportSecurity: production }));
  // A scheduled batch contains up to 500 separately encrypted message packets.
  app.use('/api/scheduled', express.json({ limit: '32mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use('/api',(req,res,next)=>requestContext.run(req,next));
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.get('origin');
      if (req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({ error: 'Cross-site requests are not allowed.' });
      // An explicit APP_URL supports a reverse proxy; same-origin requests use the actual Host.
      const nativeRequest=req.get('x-churp-client')==='native'&&mobileOrigins.includes(origin);
      if (!nativeRequest && origin && origin !== new URL(appUrl).origin && ![`${req.protocol}://${req.get('host')}`, `https://${req.get('host')}`].includes(origin)) return res.status(403).json({ error: 'Untrusted request origin.' });
    }
    next();
  });
  const accountSecurity=installAccountSecurity({app,db,auth,session,transaction,publicUser,refreshUser,endSessions:id=>{for(const stream of streams.get(id) || [])stream.end();},appUrl,testing:options.testing,mailer:options.mailer === undefined ? accountMailer() : options.mailer});
  const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: options.testing ? 1000 : 30, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many attempts. Please try again in 15 minutes.' } });
  app.get('/api/health', (req, res) => res.json({ status: one('SELECT 1 AS ok').ok === 1 ? 'ok' : 'error' }));
  app.get('/api/config', (req, res) => res.json({ googleClientId: googleClientId || null, appleSignInEnabled: !!apple, appleWebSignInEnabled: !!apple?.webClientId, vapidPublicKey: pushEnabled ? vapidPublic : null, recoveryEmailEnabled:accountSecurity.enabled,encryptionRequired }));
  installWebsite(app,{production,appUrl,explicitAppUrl:!!(options.appUrl || process.env.APP_URL)});
  app.post('/api/auth/register', authLimit, async (req, res) => {
    let username;try{username=normalizeUsername(req.body.username);}catch(e){fail(400,e.message);}
    const emailRequired=!options.testing||options.requireSignupEmail===true;
    if(emailRequired&&(!req.body.email||typeof req.body.email==='string'&&!req.body.email.trim()))fail(400,'Enter an email address to create your account.');
    const requestedEmail=req.body.email ? normalizeEmail(req.body.email) : null;
    const password = req.body.password;
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) fail(400, 'Use a password between 8 and 128 characters.');
    let dob;try{dob=birthDate(req.body.birth_date);}catch(e){fail(400,e.message);}
    const names=profileNames({birth_date:dob},req.body,{registration:true});
    const hashed = await passwordHash(password);
    if (one('SELECT 1 FROM users WHERE username=?', username)) fail(409, 'That username is already taken.');
    const id = randomUUID();
    if(requestedEmail&&one('SELECT 1 FROM users WHERE email=?',requestedEmail))fail(409,'That email is already linked to another Churp account.');
    run("INSERT INTO users(id,username,name,password,avatar_style,birth_date,first_name,last_name,display_name,pending_email) VALUES (?,?,?,?,'portrait',?,?,?,?,?)",
      id,username,names.name,hashed,dob,names.first_name,names.last_name,names.display_name,requestedEmail);
    let emailNotice=null;
    if(requestedEmail){
      const result=await accountSecurity.stage(one('SELECT * FROM users WHERE id=?',id),requestedEmail,{keepPendingOnDeliveryFailure:true});
      emailNotice=result.verificationSent?'Check your inbox to verify your email.':'Your email was saved. You can retry verification in Account settings.';
    }
    res.status(201).json({ user: session(res, one('SELECT * FROM users WHERE id=?', id)),emailNotice });
  });
  app.post('/api/auth/login', authLimit, async (req, res) => {
    const username = text(req.body.username, 'Username', 30);
    const password = req.body.password;
    if (typeof password !== 'string' || password.length > 128) fail(400, 'Enter a valid password.');
    const user = one('SELECT * FROM users WHERE username=?', username);
    // The dummy hash avoids a fast path for unknown usernames.
    const valid = await passwordMatches(password, user?.password || '00000000000000000000000000000000:' + '00'.repeat(64));
    if(user?.password&&valid)return res.json({user:session(res,user)});
    const temporaryPasswordToken=req.body.temporaryPasswordFlow===true&&await accountSecurity.claimTemporaryPassword(user,password);
    if(temporaryPasswordToken)return res.set('Cache-Control','no-store').json({temporaryPasswordToken});
    fail(401,'Your username or password is incorrect.');
  });
  const appleAuth = installAppleAuth({ app, db, auth, limited:authLimit, session, transaction, refreshUser, dataDir, sessionAge:SESSION_AGE, provider:apple });
  installGoogleAuth({app,db,auth,limited:authLimit,clientId:googleClientId,production,session,publicUser,refreshUser,transaction,testing:options.testing,verifyToken:options.googleVerifyToken});
  installNativeAuth({app,db,auth,limited:authLimit,clientId:googleClientId,appUrl,transaction,session,publicUser,refreshUser,testing:options.testing,verifyToken:options.googleVerifyToken});
  app.post('/api/auth/logout', auth, (req, res) => {
    run('DELETE FROM sessions WHERE token_hash=?', hash(req.cookies.gatherly_session));
    for (const stream of streams.get(req.user.id) || []) stream.end();
    res.clearCookie('gatherly_session', { path: '/' });
    res.json({ ok: true });
  });
  // Provider texting is retired. Production cannot re-enable it through stale
  // Railway variables. Explicit isolated test fixtures retain legacy coverage.
  const smsConfig=options.testing===true&&!production&&options.smsConfig ? options.smsConfig : {...smsConfiguration(),mode:'disabled',retired:true};
  const sms=installSms({app,db,dataDir,appUrl,transaction,refreshUser,testing:options.testing,config:smsConfig,transport:options.smsTransport,autoProcess:!(options.testing&&options.smsAutoProcess===false)});
  app.use('/api', auth);
  // Nest membership updates emit their own refresh only when preferences or read state change.
  app.use('/api',(req,res,next)=>{if(!['GET','HEAD','OPTIONS'].includes(req.method)&&! /\/(?:read|presence|activity)$/.test(req.path)&&!/^\/(?:groups\/[^/]+\/membership|nest-history\/[^/]+)$/.test(req.path))res.once('finish',()=>{if(res.statusCode<400)refreshUser(req.user.id);});next();});
  app.use('/api',(req,res,next)=>{
    const setup=req.path==='/me/account-name'||req.path==='/me/account-setup'||req.path==='/native-push/subscribe'&&req.method==='DELETE'||req.path==='/me'||/^\/me\/deletion(?:\/|$)/.test(req.path)||req.path==='/badges'||req.path==='/events'||req.path==='/sync'||/^\/family(?:\/|$)/.test(req.path)||(/^\/e2ee\//.test(req.path)&&!/^\/e2ee\/(?:uploads|legacy)(?:\/|$)/.test(req.path));
    if(setup)return next();
    try{family.requireReady(req.user.id);next();}catch(e){next(e);}
  });
  const encryption = installEncryption({app,db,uploadDir,enabled:encryptionRequired,transaction,refresh,refreshUser,group,membership,visibleCircle,testing:options.testing});
  family=installFamily({app,db,encryption,transaction,isSuspended:id=>!!suspensions.active(id),refreshUser,publicUser,testing:options.testing,onApproved:(m,c)=>{privateMessages.saveApprovedContacts(c);run("UPDATE scheduled_parts SET receipt=json_set(receipt,'$.status','stored') WHERE json_extract(receipt,'$.channel')='private' AND json_extract(receipt,'$.status')='pending_approval' AND json_extract(receipt,'$.id')=?",m.id);notifyDevice(m.user_id===c.user_low?c.user_high:c.user_low,{title:'New private message on Churp',body:'You have a private message.',url:`/?conversation=${c.id}`},null,{channel:'private',messageId:m.id});}});
  reports=installReports({app,db,dataDir,encryption,encryptionRequired,family,visibleCircle,joined,transaction,refresh,refreshUser,
    now:options.testing&&options.reportsNow?options.reportsNow:Date.now,autoArchive:!(options.testing&&options.reportsAutoArchive===false)});
  suspensions.install({app,isPlatformAdmin:reports.isPlatform,transaction,refreshUser,
    endSessions:id=>{for(const response of streams.get(id)||[])response.end();}});
  accountSecurity.adminPasswordReset(reports.isPlatform);
  const support=installSupport({app,db,dataDir,isPlatformAdmin:reports.isPlatform,family,refreshUser,transaction,testing:options.testing,
    notifySupport:(id,ticket)=>notifyDevice(id,{title:'Churp Support',body:'You have a new support message.',url:`/?conversation=support&ticket=${encodeURIComponent(ticket)}`})});
  installAdminTrees({app,db,isPlatformAdmin:reports.isPlatform,transaction,refresh});
  const adminOverview=installAdminOverview({app,db,isPlatformAdmin:reports.isPlatform,sessionAge:SESSION_AGE});
  app.use('/api',(req,res,next)=>{
    const meaningful=req.method==='POST'&&/^\/(?:communities|invitations\/accept|groups\/[^/]+\/(?:join|messages)|private\/conversations\/[^/]+\/messages|messages\/[^/]+\/(?:poll\/vote|rsvp\/respond))$/.test(req.path);
    if(meaningful)res.once('finish',()=>{
      if(res.statusCode>=200&&res.statusCode<300){
        try{adminOverview.recordAction(req.user.id);}catch(error){console.error('Could not record dashboard activity',error.message);}
      }
    });
    next();
  });
  app.get('/api/backups/status',(req,res)=>{if(!reports.isPlatform(req.user.id))fail(404,'Backup settings not found.');res.json(app.locals.backups?.snapshot()||{enabled:false,configured:false,running:false,phase:'idle'});});
  app.post('/api/backups/run',rateLimit({windowMs:3600000,limit:4,keyGenerator:req=>req.user.id,message:{error:'Please wait before starting another backup.'}}),(req,res)=>{if(!reports.isPlatform(req.user.id))fail(404,'Backup settings not found.');try{if(!app.locals.backups)fail(409,'Off-site backups are not configured.');res.status(202).json(app.locals.backups.run());}catch(error){if(!error.status)error.status=409;throw error;}});
  const accountDeletion=installAccountDeletion({app,db,appleAuth,uploadDir,transaction,family,refresh,endSessions:id=>{for(const stream of streams.get(id)||[])stream.end();},googleClientId,googleVerifyToken:options.googleVerifyToken,testing:options.testing});
  app.get('/api/sync',(req,res)=>res.json({version:`${syncEpoch}:${globalSyncRevision}:${syncRevisions.get(req.user.id)||0}`}));
  const badges=createBadges({db,family,encryptionRequired,smsUnread:uid=>sms.unread(uid),supportUnread:support.unreadCount});
  app.get('/api/badges',(req,res)=>{res.set('Cache-Control','no-store');res.json(badges.snapshot(req.user.id));});
  function pushEligible(uid,source){
    if(!family.ready(uid))return false;
    if(!source)return true;
    if(source.channel==='calendar')return !!calendars?.canNotify(uid,source);
    if(source.channel==='family-review'){const m=one('SELECT conversation_id FROM private_messages WHERE id=? AND intro=1',source.messageId),c=m&&one('SELECT * FROM private_conversations WHERE id=?',m.conversation_id);return !!c&&(family.guardian(uid,c.user_low)||family.guardian(uid,c.user_high));}
    if(source.channel==='phone-draft')return phoneDrafts.canNotify(uid,source.messageId);
    if(source.channel==='nest'){
      const m=one('SELECT * FROM messages WHERE id=? AND deleted=0',source.messageId);
      return !!m&&!!one('SELECT 1 FROM group_members gm JOIN groups g ON g.id=gm.group_id JOIN community_members cm ON cm.community_id=g.community_id AND cm.user_id=gm.user_id WHERE gm.group_id=? AND gm.user_id=? AND gm.muted=0 AND gm.last_read<?',m.group_id,uid,m.id)&&(!encryptionRequired||encryption.canRead(uid,m));
    }
    if(source.channel==='private'){
      const m=one('SELECT * FROM private_messages WHERE id=?',source.messageId),c=m&&one('SELECT * FROM private_conversations WHERE id=?',m.conversation_id);
      return !!c&&[c.user_low,c.user_high].includes(uid)&&(m.user_id!==uid||c.user_low===c.user_high)&&!m.removed_by&&!m.deleted&&!family.parentBlocked(c)&&!c.blocked_low&&!c.blocked_high&&m.id>(c.user_low===uid?c.read_low:c.read_high)&&family.pairAllowed(c.user_low,c.user_high);
    }
    if(source.channel==='sms')return sms.mode!=='disabled'&&!!one("SELECT 1 FROM sms_messages m JOIN sms_threads t ON t.id=m.thread_id JOIN community_members cm ON cm.community_id=t.community_id AND cm.user_id=t.owner_id WHERE m.id=? AND t.owner_id=? AND m.direction='inbound' AND m.created_at>t.read_through",source.messageId,uid);
    return false;
  }
  function previewMessage(uid,source){
    if(!source||!['nest','private'].includes(source.channel)||!Number.isSafeInteger(source.messageId)||source.messageId<1)return null;
    const m=one(`SELECT * FROM ${source.channel==='nest'?'messages':'private_messages'} WHERE id=?`,source.messageId);
    if(!m)return null;
    if(source.channel==='nest'){
      if(m.deleted||!one('SELECT 1 FROM group_members gm JOIN groups g ON g.id=gm.group_id JOIN community_members cm ON cm.community_id=g.community_id AND cm.user_id=gm.user_id WHERE gm.group_id=? AND gm.user_id=?',m.group_id,uid)||encryptionRequired&&!encryption.canRead(uid,m))return null;
    }else{
      const c=one('SELECT * FROM private_conversations WHERE id=?',m.conversation_id);
      if(!c||![c.user_low,c.user_high].includes(uid)||c.blocked_low||c.blocked_high||m.removed_by||m.deleted||family.parentBlocked(c)||!family.pairAllowed(c.user_low,c.user_high))return null;
    }
    return m;
  }
  function pushPreviewAllowed(uid,source,preview){
    if(source?.channel==='sms')return pushEligible(uid,source);
    const m=previewMessage(uid,source);
    return !!m&&(m.content_client_id||m.client_id)===preview.client_id&&m.user_id===preview.sender_id&&(!m.edit_version||m.edit_version===0);
  }
  const push=createPushNotifications({db,dataDir,enabled:pushEnabled,badge:uid=>badges.snapshot(uid).count,eligible:pushEligible,canPreview:pushPreviewAllowed,
    now:options.testing&&options.pushNow?options.pushNow:Date.now,autoProcess:!(options.testing&&options.pushAutoProcess===false),
    send:options.testing&&options.pushSender?options.pushSender:(subscription,body)=>webPush.sendNotification(subscription,body,{TTL:3600,timeout:10000,proxy:process.env.HTTPS_PROXY||process.env.https_proxy})});
  const nativePush=installNativePush({app,db,auth,limited:authLimit,eligible:pushEligible,badge:uid=>badges.snapshot(uid).count,providers:options.testing&&options.nativePushProviders?options.nativePushProviders:nativePushProviders()});
  function notifyDevice(...args){push.notify(...args).catch(()=>{});nativePush.notify(...args).catch(()=>{});}
  function encryptedPreview(uid,context,channel,contextName){
    const packet=context?.notificationPreviews?.find(p=>p.userId===uid),identity=context&&encryption.identity(context.sender.id);
    return packet&&identity?{ciphertext:packet.ciphertext,client_id:context.clientId,channel,sender_id:context.sender.id,sender_name:context.sender.name,context_name:contextName,signer_key:identity.public_key,signer_fingerprint:identity.fingerprint}:null;
  }
  app.get('/api/push/privacy',(req,res)=>{res.set('Cache-Control','no-store');res.json({user_id:req.user.id,show_previews:!!req.user.notification_previews,device_approved:!!one('SELECT 1 FROM e2ee_devices WHERE id=? AND user_id=?',req.get('x-churp-device')||'',req.user.id),can_preview:['nest','private','sms'].includes(req.query.channel)&&pushPreviewAllowed(req.user.id,{channel:req.query.channel,messageId:req.query.channel==='sms'?req.query.message_id:Number(req.query.message_id)},{client_id:req.query.client_id,sender_id:req.query.sender_id})});});
  app.get('/api/push/message',(req,res)=>{
    res.set('Cache-Control','no-store');
    const source={channel:req.query.channel,messageId:Number(req.query.message_id)},approved=!!one('SELECT 1 FROM e2ee_devices WHERE id=? AND user_id=?',req.get('x-churp-device')||'',req.user.id);
    const result={user_id:req.user.id,show_previews:!!req.user.notification_previews,device_approved:approved,can_preview:false};
    if(!result.show_previews)return res.json(result);
    const m=previewMessage(req.user.id,source);if(!m)return res.json(result);
    const signerId=m.encrypted_by||m.user_id,identity=encryption.identity(signerId),historical=one('SELECT public_key FROM e2ee_key_history WHERE user_id=? AND fingerprint=?',signerId,m.signer_fingerprint||'');
    const sender=one('SELECT name FROM users WHERE id=?',m.user_id),nest=source.channel==='nest'?one('SELECT name FROM groups WHERE id=?',m.group_id):null;
    result.can_preview=true;
    result.context={channel:source.channel,message_id:m.id,client_id:m.content_client_id||m.client_id,sender_id:m.user_id,signer_id:signerId,sender_name:sender?.name||'Someone',context_name:nest?.name||null,group_id:m.group_id||null,conversation_id:m.conversation_id||null,content_type:m.message_kind||'chat',recipient_hash:m.recipient_hash,reply_to:m.reply_to??null,self_encrypted:!!m.self_encrypted,edit_version:m.edit_version||0,edit_client_id:m.edit_client_id||null};
    if(approved&&m.ciphertext&&identity){
      const delivered=source.channel==='private'?one('SELECT ciphertext FROM private_delivery_copies WHERE message_id=? AND user_id=?',m.id,req.user.id):null;
      result.message={ciphertext:delivered?.ciphertext||m.ciphertext,signer_key:historical?.public_key||identity.public_key,signer_fingerprint:m.signer_fingerprint||identity.fingerprint};
      const recipient=encryption.identity(req.user.id);result.recipient_identity={fingerprint:recipient?.fingerprint,custody:recipient?.custody};
    }
    res.json(result);
  });
  app.patch('/api/me/notification-privacy',(req,res)=>{
    if(typeof req.body.show_previews!=='boolean')fail(400,'Choose whether to show message previews.');
    run('UPDATE users SET notification_previews=? WHERE id=?',Number(req.body.show_previews),req.user.id);refreshUser(req.user.id);
    res.json({user:publicUser(one('SELECT * FROM users WHERE id=?',req.user.id))});
  });

  app.get('/api/me', (req,res)=>res.json({user:publicUser(req.user)}));
  app.patch('/api/me/account-name',(req,res)=>{
    const u=req.user;
    const priorDisplay=u.display_name??(!u.first_name?u.name:null);
    const names=profileNames(u,{
      first_name:req.body.first_name,last_name:req.body.last_name,display_name:priorDisplay??'',
    },{requireFullName:true});
    run('UPDATE users SET first_name=?,last_name=?,display_name=?,name=? WHERE id=?',
      names.first_name,names.last_name,names.display_name,names.name,u.id);
    refresh();
    res.json({user:publicUser(one('SELECT * FROM users WHERE id=?',u.id))});
  });
  app.patch('/api/me/account-setup',authLimit,async(req,res)=>{
    const u=req.user;
    const priorDisplay=u.display_name??(!u.first_name?u.name:null);
    const names=profileNames(u,{
      first_name:u.first_name||req.body.first_name,last_name:u.last_name||req.body.last_name,display_name:priorDisplay??'',
    },{requireFullName:true});
    const email=hasAccountEmail(u)?null:normalizeEmail(req.body.email);
    let emailNotice=null;
    if(email){
      const result=await accountSecurity.stage(u,email,{keepPendingOnDeliveryFailure:true});
      emailNotice=result.verificationSent?'Check your inbox to verify your email.':'Your email was saved. You can retry verification in Account settings.';
    }
    run('UPDATE users SET first_name=?,last_name=?,display_name=?,name=? WHERE id=?',
      names.first_name,names.last_name,names.display_name,names.name,u.id);
    refresh();
    res.json({user:publicUser(one('SELECT * FROM users WHERE id=?',u.id)),emailNotice});
  });
  accountDeletion.installAdminDeletion(reports.isPlatform);
  app.patch('/api/admin/users/:id/profile',(req,res)=>{
    if(!reports.isPlatform(req.user.id))fail(403,'Churp platform admin access is required.');
    const user=one('SELECT * FROM users WHERE id=? AND deleted_at IS NULL',req.params.id);
    if(!user)fail(404,'This account is no longer available.');
    if(reports.isPlatform(user.id))fail(409,'Platform admins can edit their own profile from Account settings.');
    const {field,value}=req.body;
    if(['name','first_name','last_name'].includes(field)){
      const names=profileNames(user,{[field]:value});
      run('UPDATE users SET name=?,first_name=?,last_name=?,display_name=? WHERE id=?',
        names.name,names.first_name,names.last_name,names.display_name,user.id);
    }else if(field==='username'){
      let username;try{username=normalizeUsername(value);}catch(e){fail(400,e.message);}
      if(one('SELECT 1 FROM users WHERE username=? AND id<>?',username,user.id))fail(409,'That username is already taken. Choose another.');
      run('UPDATE users SET username=? WHERE id=?',username,user.id);
    }else fail(400,'Choose an editable profile field.');
    refreshUser(user.id);res.json({ok:true});
  });
  const usernameChecks=rateLimit({windowMs:60000,limit:options.testing?1000:60,keyGenerator:req=>req.user.id,message:{error:'Please wait a moment before checking more usernames.'}});
  const usernameChanges=rateLimit({windowMs:15*60000,limit:options.testing?1000:20,keyGenerator:req=>req.user.id,message:{error:'Please wait before changing your username again.'}});
  app.get('/api/me/username',usernameChecks,(req,res)=>{
    let username;try{username=normalizeUsername(req.query.username);}catch(e){fail(400,e.message);}
    res.json({username,available:!one('SELECT 1 FROM users WHERE username=? AND id<>?',username,req.user.id),current:username===req.user.username});
  });
  app.patch('/api/me/username',usernameChanges,(req,res)=>{
    let username;try{username=normalizeUsername(req.body.username);}catch(e){fail(400,e.message);}
    try{transaction(()=>{if(one('SELECT 1 FROM users WHERE username=? AND id<>?',username,req.user.id))fail(409,'That username is already taken. Choose another.');run('UPDATE users SET username=? WHERE id=?',username,req.user.id);});}
    catch(e){if(e.errcode===2067||/UNIQUE constraint failed: users.username/.test(e.message))fail(409,'That username is already taken. Choose another.');throw e;}
    refresh();res.json({user:publicUser(one('SELECT * FROM users WHERE id=?',req.user.id))});
  });
  installContacts({app,db,transaction,refreshUser,family,testing:options.testing});
  installRecipientScopes({app,db,groupAdmin,membership});
  const privateMessages=installPrivateMessages({app,db,supportUnread:support.unreadCount,encryption,family,transaction,refreshUser,group,groupAdmin,testing:options.testing,notifyIntro:(c,id)=>{for(const parent of new Set([...family.parents(c.user_low),...family.parents(c.user_high)].map(p=>p.parent_id)))notifyDevice(parent,{title:'New message request',body:'Review a first message in Family & youth protection.',url:'/'},null,{channel:'family-review',messageId:id});},notifyPrivate:(uid,id,context)=>notifyDevice(uid,{title:'New private message on Churp',body:'You have a private message.',url:`/?conversation=${id}`},encryptedPreview(uid,context,'private'),{channel:'private',messageId:context.id})});
  installReactions({app,db,encryption,encryptionRequired,family,visibleCircle,joined,transaction,refresh,refreshUser,testing:options.testing});
  installPolls({app,db,encryption,encryptionRequired,visibleCircle,joined,groupAdmin,transaction,refresh,testing:options.testing});
  calendars=installCalendars({app,db,dataDir,appUrl,membership,visibleCircle,joined,groupAdmin,refresh,family,now:options.calendarNow||Date.now,autoProcess:!(options.testing&&options.calendarAutoProcess===false),notify:(...args)=>Promise.allSettled([push.notify(...args),nativePush.notify(...args)])});
  installRsvps({app,db,encryption,encryptionRequired,visibleCircle,joined,groupAdmin,transaction,refresh,testing:options.testing});
  installDocuments({app,db,encryption,encryptionRequired,visibleCircle,joined,groupAdmin,transaction,refresh,testing:options.testing});
  const assignments=installAssignments({app,db,encryption,encryptionRequired,visibleCircle,joined,groupAdmin,transaction,refresh,testing:options.testing});
  app.post('/api/me/birds/unlock', rateLimit({ windowMs: 15 * 60 * 1000, limit: options.testing ? 1000 : 10,
    keyGenerator: req => req.user.id, message: { error: 'Too many code attempts. Please try again in 15 minutes.' } }), (req, res) => {
    const code=typeof req.body.code==='string'?req.body.code.trim():null;
    if(code!=='Goose'&&code!==(process.env.BIRD_UNLOCK_CODE||'Churp'))fail(400,'That code was not recognized. Please try again.');
    transaction(() => {
      for (const bird of BIRDS.filter(b => code==='Goose'?b.id==='goose':!b.free&&!b.secret)) run("INSERT OR IGNORE INTO bird_unlocks(user_id,bird_id,source) VALUES (?,?,'code')",req.user.id,bird.id);
    });
    refreshUser(req.user.id);
    res.json({ user: publicUser(req.user) });
  });
  app.patch('/api/me', (req, res) => {
    const names=profileNames(req.user,req.body);
    const submitted=req.body.tree_display_names;
    if(submitted!==undefined&&(!submitted||typeof submitted!=='object'||Array.isArray(submitted)))fail(400,'Choose valid Tree display names.');
    const treeNames=Object.entries(submitted??{}).map(([id,value])=>[id,validateTreeName(value)]);
    for(const [id] of treeNames)membership(req.user.id,id);
    const avatarId = req.body.avatar_id === undefined ? req.user.avatar_id : avatar(req.user.id, req.body.avatar_id);
    const petAnimations=req.body.pet_animations===undefined?req.user.pet_animations:boolean(req.body.pet_animations,'Pet animations');
    const birdId = req.body.bird_id === undefined ? activeBird(req.user.bird_id,req.user.id) : req.body.bird_id;
    if (!getBird(birdId)) fail(400, 'Choose a bird from the collection.');
    if (!birdAvailable(getBird(birdId),req.user.id)) fail(403,`${getBird(birdId).name} is not currently available. Its holiday season is ${seasonalLabel(getBird(birdId),birdNow())}.`);
    if (!unlockedBirds(req.user.id).includes(birdId)) fail(403, 'Unlock this bird before selecting it.');
    const style = req.body.avatar_style ?? (req.body.avatar_id === undefined ? req.user.avatar_style : 'photo');
    // Older open clients may still send 'bird'; keep their pet separate from the portrait.
    if (!['photo','bird','portrait'].includes(style)) fail(400, 'Choose a bird avatar or profile photo.');
    const choice = req.body.avatar_choice === undefined ? req.user.avatar_choice : req.body.avatar_choice;
    if (!getAvatar(choice)) fail(400,'Choose an avatar from the collection.');
    const last = req.body.last_community_id === undefined ? req.user.last_community_id : req.body.last_community_id;
    if (last !== null) membership(req.user.id, last);
    transaction(()=>{
      run('UPDATE users SET name=?,first_name=?,last_name=?,display_name=?,avatar_id=?,bird_id=?,pet_animations=?,avatar_style=?,avatar_choice=?,last_community_id=? WHERE id=?',
        names.name,names.first_name,names.last_name,names.display_name,avatarId,birdId,petAnimations,style==='bird'?'portrait':style,choice,last,req.user.id);
      for(const [id,name] of treeNames){
        if(name)run(`INSERT INTO tree_display_names VALUES (?,?,?) ON CONFLICT(community_id,user_id) DO UPDATE SET display_name=excluded.display_name`,id,req.user.id,name);
        else run('DELETE FROM tree_display_names WHERE community_id=? AND user_id=?',id,req.user.id);
      }
    });
    refresh();
    res.json({ user: publicUser(one('SELECT * FROM users WHERE id=?', req.user.id)) });
  });
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no', 'Cache-Control': 'no-store' });
    res.flushHeaders();
    res.write('event: connected\ndata: {}\n\n');
    const set = streams.get(req.user.id) || new Set();
    set.add(res); streams.set(req.user.id, set);
    const heartbeat = setInterval(() => {
      if (!one('SELECT 1 FROM sessions WHERE token_hash=? AND expires_at>?', hash(req.cookies.gatherly_session), Date.now())) return res.end();
      res.write(': heartbeat\n\n');
    }, 25000);
    req.on('close', () => { clearInterval(heartbeat); set.delete(res); if (!set.size) streams.delete(req.user.id); });
  });
  app.get('/api/communities', (req, res) => res.json({ communities: all(`SELECT c.*,m.role,
    (SELECT COUNT(*) FROM community_members WHERE community_id=c.id) AS member_count
    FROM communities c JOIN community_members m ON m.community_id=c.id WHERE m.user_id=? AND c.archived_at IS NULL ORDER BY c.name`, req.user.id) }));
  app.post('/api/communities', (req, res) => {
    const name = text(req.body.name, 'Tree name');
    const desc = description(req.body.description);
    const id = randomUUID(), pic = avatar(req.user.id, req.body.avatar_id ?? null);
    transaction(() => {
      run('INSERT INTO communities(id,name,description,owner_id,avatar_id) VALUES (?,?,?,?,?)', id, name, desc, req.user.id, pic);
      adminOverview.recordTree(id);
      run("INSERT INTO community_members VALUES (?,?,'owner')", id, req.user.id);
      run('UPDATE users SET last_community_id=? WHERE id=?', id, req.user.id);
    });
    res.status(201).json({ community: community(id) });
  });
  app.get('/api/communities/:id', (req, res) => {
    const c = community(req.params.id);
    const m = membership(req.user.id, c.id);
    const circles = all(`SELECT g.*,(SELECT COUNT(*) FROM group_members WHERE group_id=g.id) AS member_count
      FROM groups g WHERE community_id=? ORDER BY name COLLATE NOCASE`, c.id).map(g => {
      const gm = joined(req.user.id, g.id), admin = groupAdmin(req.user.id, g);
      if (g.private && !gm && !admin) return null;
      const counts = gm ? one(`SELECT COUNT(*) AS unread,COALESCE(SUM(urgent),0) AS urgent_unread FROM messages
        WHERE group_id=? AND id>? AND user_id<>? AND deleted=0 AND message_kind NOT IN ('poll_vote','rsvp_response','assignment_op','document_update') ${encryptionRequired ? 'AND e2ee_version=1 AND id>?' : ''}`, g.id, gm.last_read, req.user.id,...(encryptionRequired ? [gm.joined_after] : [])) : { unread: 0, urgent_unread: 0 };
      return { ...g, is_admin: !!admin, joined: !!gm, muted: !!gm?.muted, pin_position: gm?.pin_position ?? null,
        marked_unread: !!gm?.marked_unread, joined_after: gm?.joined_after ?? null, self_encrypted: encryptionRequired && encryption.protection(g.id).self_encrypted, ...counts };
    }).filter(Boolean);
    const subs = all('SELECT * FROM subcommunities WHERE community_id=? ORDER BY name COLLATE NOCASE', c.id)
      .map(s => {
        const children = circles.filter(g => g.subcommunity_id === s.id);
        return { ...s, is_admin: subAdmin(req.user.id, s), groups: children,
          joined: !!one('SELECT 1 FROM collection_members WHERE subcommunity_id=? AND user_id=?', s.id, req.user.id),
          unread: children.reduce((n,g) => n + g.unread,0), marked_unread: children.some(g => g.marked_unread),
          urgent_unread: children.reduce((n,g) => n + g.urgent_unread,0) };
      });
    res.json({ community: { ...c, role: m.role, is_admin: ['owner','admin'].includes(m.role),
      member_count: one('SELECT COUNT(*) AS n FROM community_members WHERE community_id=?', c.id).n,
      subcommunities: subs, circles, pending_creation_count: all("SELECT * FROM creation_requests WHERE community_id=? AND status='pending'",c.id).filter(r => canReview(req.user.id,r)).length } });
  });
  function updateSpace(req, res, type) {
    const table = { community: 'communities', subcommunity: 'subcommunities', group: 'groups' }[type];
    const entity = type === 'community' ? community(req.params.id) : type === 'subcommunity' ? sub(req.params.id) : group(req.params.id);
    const allowed = type === 'community' ? communityAdmin(req.user.id, entity.id) : type === 'subcommunity' ? subAdmin(req.user.id, entity) : groupAdmin(req.user.id, entity);
    if (!allowed) fail(403, 'Only an admin of this space can change its settings.');
    const name = req.body.name === undefined ? entity.name : text(req.body.name, 'Name');
    const desc = req.body.description === undefined ? entity.description : description(req.body.description);
    const pic = req.body.avatar_id === undefined || req.body.avatar_id === entity.avatar_id ? entity.avatar_id : avatar(req.user.id, req.body.avatar_id);
    const branchApproval = type === 'community' ? boolean(req.body.branch_approval_required === undefined ? !!entity.branch_approval_required : req.body.branch_approval_required, 'Branch approval') : null;
    const nestApproval = type === 'community' ? boolean(req.body.nest_approval_required === undefined ? !!entity.nest_approval_required : req.body.nest_approval_required, 'Nest approval') : null;
    let priv, adminOnly, hideHistory;
    if (type === 'group') {
      priv = req.body.private === undefined ? entity.private : boolean(req.body.private, 'Private');
      hideHistory = req.body.hide_history === undefined ? entity.hide_history : boolean(req.body.hide_history, 'Hide previous messages');
      adminOnly = req.body.admin_only === undefined ? entity.admin_only : boolean(req.body.admin_only, 'Admin-only posting');
    }
    let parentId = entity.subcommunity_id;
    if (type === 'group' && req.body.subcommunity_id !== undefined && req.body.subcommunity_id !== parentId) {
      if (!communityAdmin(req.user.id, entity.community_id)) fail(403, 'Only Tree admins can move Nests.');
      parentId = req.body.subcommunity_id;
      if (parentId !== null && (typeof parentId !== 'string' || sub(parentId).community_id !== entity.community_id)) fail(400, 'Choose a Branch in this Tree.');
    }
    transaction(() => {
      run(`UPDATE ${table} SET name=?,description=?,avatar_id=? WHERE id=?`, name, desc, pic, entity.id);
      if (type === 'group') {
        run('UPDATE groups SET private=?,admin_only=?,hide_history=?,subcommunity_id=? WHERE id=?', priv, adminOnly, hideHistory, parentId, entity.id);
        if (entity.hide_history && !hideHistory) run('UPDATE group_members SET share_history=1 WHERE group_id=?',entity.id);
      }
      if (type === 'community') run('UPDATE communities SET branch_approval_required=?,nest_approval_required=? WHERE id=?',branchApproval,nestApproval,entity.id);
    });
    refresh(type === 'community' ? entity.id : entity.community_id);
    res.json({ ok: true });
  }
  app.patch('/api/communities/:id', (req, res) => updateSpace(req, res, 'community'));
  app.patch('/api/subcommunities/:id', (req, res) => updateSpace(req, res, 'subcommunity'));
  app.patch('/api/groups/:id', (req, res) => updateSpace(req, res, 'group'));
  function deleteSpace(req,res,type) {
    const branch=type === 'subcommunity';
    const entity=branch ? sub(req.params.id) : group(req.params.id);
    if (!(branch ? subAdmin(req.user.id,entity) : groupAdmin(req.user.id,entity))) fail(403,'Only an admin of this space can delete it.');
    if (req.body?.confirm_name !== entity.name) fail(409,'Type the current name exactly to confirm deletion. Refresh if the name has changed.');
    const cid=entity.community_id;
    const preserved=branch ? one('SELECT COUNT(*) AS n FROM groups WHERE subcommunity_id=?',entity.id).n : 0;
    transaction(() => {
      if (branch) {
        // Remove the container without cascading into its conversations.
        run('UPDATE groups SET subcommunity_id=NULL WHERE subcommunity_id=?',entity.id);
        run(`UPDATE creation_requests SET deleted_parent_name=?,parent_id=NULL,
          status=CASE WHEN status='pending' THEN 'cancelled' ELSE status END,
          reviewed_by=CASE WHEN status='pending' THEN ? ELSE reviewed_by END,
          reviewed_at=CASE WHEN status='pending' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE reviewed_at END
          WHERE parent_id=?`,entity.name,req.user.id,entity.id);
      }
      run('DELETE FROM scoped_admins WHERE scope_type=? AND scope_id=?',type,entity.id);
      run('UPDATE creation_requests SET result_deleted=1 WHERE kind=? AND result_id=?',branch ? 'branch' : 'nest',entity.id);
      // Nest deletion cascades messages, threads, attachment links, invitations,
      // notification records, memberships and personal preferences in SQLite.
      run(`DELETE FROM ${branch ? 'subcommunities' : 'groups'} WHERE id=?`,entity.id);
      if (!branch) {
        const users=all('SELECT DISTINCT gm.user_id FROM group_members gm JOIN groups g ON g.id=gm.group_id WHERE g.community_id=? AND gm.pin_position IS NOT NULL',cid);
        for (const {user_id} of users) {
          const pins=all('SELECT gm.group_id FROM group_members gm JOIN groups g ON g.id=gm.group_id WHERE gm.user_id=? AND g.community_id=? AND gm.pin_position IS NOT NULL ORDER BY gm.pin_position,g.id',user_id,cid);
          pins.forEach((p,i)=>run('UPDATE group_members SET pin_position=? WHERE group_id=? AND user_id=?',i,p.group_id,user_id));
        }
      }
    });
    refresh(cid); res.json({ok:true,preserved_nests:preserved});
  }
  app.delete('/api/subcommunities/:id',(req,res)=>deleteSpace(req,res,'subcommunity'));
  app.delete('/api/groups/:id',(req,res)=>deleteSpace(req,res,'group'));
  app.delete('/api/communities/:id', (req,res) => {
    const c = community(req.params.id);
    if (c.owner_id !== req.user.id) fail(403,'Only the Tree owner can delete this Tree.');
    if (req.body?.confirm_name !== c.name) fail(409,'Type the current Tree name exactly to confirm deletion.');
    const affected = all('SELECT user_id FROM community_members WHERE community_id=?',c.id);
    transaction(() => {
      // Polymorphic scoped roles do not have foreign keys; remove them explicitly.
      run(`DELETE FROM scoped_admins WHERE
        (scope_type='subcommunity' AND scope_id IN (SELECT id FROM subcommunities WHERE community_id=?)) OR
        (scope_type='group' AND scope_id IN (SELECT id FROM groups WHERE community_id=?))`,c.id,c.id);
      run('UPDATE users SET last_community_id=NULL WHERE last_community_id=?',c.id);
      run('DELETE FROM communities WHERE id=?',c.id);
    });
    // Memberships have been removed, so notify the captured members directly.
    for (const {user_id} of affected) refreshUser(user_id);
    res.json({ok:true});
  });
  // Creation and review share the same validated draft and atomic insert path.
  function canReview(userId, request) {
    if (!one('SELECT 1 FROM community_members WHERE community_id=? AND user_id=?',request.community_id,userId)) return false;
    return request.kind === 'nest' && request.parent_id
      ? subAdmin(userId,sub(request.parent_id)) : communityAdmin(userId,request.community_id);
  }
  function requestView(r, userId) {
    return { ...r, payload:JSON.parse(r.payload), can_review:canReview(userId,r),
      requester_name:one('SELECT name FROM users WHERE id=?',r.requester_id).name,
      parent_name:r.parent_id ? sub(r.parent_id).name : r.deleted_parent_name ? `${r.deleted_parent_name} (deleted)` : null };
  }
  function insertSpace(cid, kind, parentId, draft, creatorId) {
    const id = randomUUID();
    if (kind === 'branch') {
      run('INSERT INTO subcommunities(id,community_id,name,description,avatar_id) VALUES (?,?,?,?,?)',id,cid,draft.name,draft.description,draft.avatar_id);
      run('INSERT INTO collection_members VALUES (?,?)',id,creatorId);
    } else {
      run('INSERT INTO groups(id,community_id,subcommunity_id,name,description,avatar_id,private,admin_only,hide_history) VALUES (?,?,?,?,?,?,?,?,?)',
        id,cid,parentId,draft.name,draft.description,draft.avatar_id,draft.private,draft.admin_only,draft.hide_history ?? 1);
      run('INSERT INTO group_members(group_id,user_id) VALUES (?,?)',id,creatorId);
      if (parentId) run('INSERT OR IGNORE INTO collection_members VALUES (?,?)',parentId,creatorId);
    }
    // The creator manages this space, never the whole Tree.
    if (!communityAdmin(creatorId,cid)) run('INSERT INTO scoped_admins VALUES (?,?,?)',kind === 'branch' ? 'subcommunity' : 'group',id,creatorId);
    return id;
  }
  function createSpace(req,res,cid,kind,parentId=null) {
    const c=community(cid); membership(req.user.id,cid);
    if (parentId !== null && (typeof parentId !== 'string' || sub(parentId).community_id !== cid)) fail(400,'Choose a Branch in this Tree.');
    const draft={ name:text(req.body.name,kind === 'branch' ? 'Branch name' : 'Nest name'), description:description(req.body.description), avatar_id:avatar(req.user.id,req.body.avatar_id ?? null) };
    if (kind === 'nest') Object.assign(draft,{private:boolean(req.body.private ?? false,'Private'),admin_only:boolean(req.body.admin_only ?? false,'Admin-only posting'),hide_history:boolean(req.body.hide_history ?? false,'Hide previous messages')});
    const admin=canReview(req.user.id,{community_id:cid,kind,parent_id:parentId});
    if (!admin && (kind === 'branch' ? c.branch_approval_required : c.nest_approval_required)) {
      const payload=JSON.stringify(draft);
      const duplicate=one("SELECT * FROM creation_requests WHERE community_id=? AND requester_id=? AND kind=? AND parent_id IS ? AND payload=? AND status='pending'",cid,req.user.id,kind,parentId,payload);
      if (duplicate) return res.status(202).json({request:requestView(duplicate,req.user.id)});
      if (one("SELECT COUNT(*) AS n FROM creation_requests WHERE community_id=? AND requester_id=? AND status='pending'",cid,req.user.id).n >= 20) fail(409,'You already have 20 requests awaiting approval in this Tree.');
      const id=randomUUID();
      run('INSERT INTO creation_requests(id,community_id,requester_id,kind,parent_id,payload) VALUES (?,?,?,?,?,?)',id,cid,req.user.id,kind,parentId,payload);
      refresh(cid); return res.status(202).json({request:requestView(one('SELECT * FROM creation_requests WHERE id=?',id),req.user.id)});
    }
    const id=transaction(() => insertSpace(cid,kind,parentId,draft,req.user.id));
    refresh(cid); res.status(201).json(kind === 'branch' ? {subcommunity:sub(id)} : {group:group(id)});
  }
  app.post('/api/communities/:id/subcommunities',(req,res) => createSpace(req,res,req.params.id,'branch'));
  app.get('/api/communities/:id/creation-requests',(req,res) => {
    membership(req.user.id,req.params.id);
    const requests=all('SELECT * FROM creation_requests WHERE community_id=? ORDER BY created_at DESC,id',req.params.id)
      .filter(r => r.requester_id === req.user.id || canReview(req.user.id,r)).map(r => requestView(r,req.user.id));
    res.json({requests});
  });
  app.post('/api/creation-requests/:id/review',(req,res) => {
    const request=one('SELECT * FROM creation_requests WHERE id=?',req.params.id) || fail(404,'Request not found.');
    if (!canReview(req.user.id,request)) fail(403,'Only admins of the requested space can review this request.');
    if (!['approve','reject'].includes(req.body.decision)) fail(400,'Choose approve or reject.');
    const updated=transaction(() => {
      if (request.status !== 'pending') fail(409,'This request has already been reviewed.');
      membership(request.requester_id,request.community_id);
      const draft=JSON.parse(request.payload);
      // Validate the parent and uploaded image again at approval time.
      if (request.parent_id && sub(request.parent_id).community_id !== request.community_id) fail(400,'The Branch no longer belongs to this Tree.');
      if (req.body.decision === 'approve') avatar(request.requester_id,draft.avatar_id);
      const resultId=req.body.decision === 'approve' ? insertSpace(request.community_id,request.kind,request.parent_id,draft,request.requester_id) : null;
      run("UPDATE creation_requests SET status=?,reviewed_by=?,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),result_id=? WHERE id=?",
        resultId ? 'approved' : 'rejected',req.user.id,resultId,request.id);
      return one('SELECT * FROM creation_requests WHERE id=?',request.id);
    });
    refresh(request.community_id); res.json({request:requestView(updated,req.user.id)});
  });
  app.post('/api/subcommunities/:id/join', (req, res) => {
    const s = sub(req.params.id); membership(req.user.id,s.community_id);
    run('INSERT OR IGNORE INTO collection_members VALUES (?,?)',s.id,req.user.id);
    refreshUser(req.user.id); res.json({ ok:true });
  });
  app.delete('/api/subcommunities/:id/join', (req, res) => {
    const s = sub(req.params.id); membership(req.user.id,s.community_id);
    // Leaving the collection keeps Circle membership, pins, and notification choices.
    run('DELETE FROM collection_members WHERE subcommunity_id=? AND user_id=?',s.id,req.user.id);
    refreshUser(req.user.id); res.json({ ok:true });
  });
  function joinParent(userId, g) {
    if (g.subcommunity_id) run('INSERT OR IGNORE INTO collection_members VALUES (?,?)',g.subcommunity_id,userId);
  }
  app.post('/api/subcommunities/:id/groups', (req,res) => { const s=sub(req.params.id); createSpace(req,res,s.community_id,'nest',s.id); });
  app.post('/api/communities/:id/circles', (req,res) => createSpace(req,res,req.params.id,'nest',req.body.subcommunity_id ?? null));
  app.get('/api/communities/:id/members', (req, res) => {
    membership(req.user.id, req.params.id);
    res.json({ members: all(`SELECT u.id,${treeDisplayName('u','m.community_id')} AS name,u.username,u.avatar_id,u.bird_id,u.avatar_choice,u.avatar_style,m.role FROM users u
      JOIN community_members m ON m.user_id=u.id WHERE m.community_id=? ORDER BY name COLLATE NOCASE`, req.params.id),
      assignments: all(`SELECT a.* FROM scoped_admins a WHERE
        (a.scope_type='subcommunity' AND a.scope_id IN (SELECT id FROM subcommunities WHERE community_id=?)) OR
        (a.scope_type='group' AND a.scope_id IN (SELECT id FROM groups WHERE community_id=?))`, req.params.id, req.params.id)
        .filter(a => a.scope_type !== 'group' || (() => { try { visibleCircle(req.user.id, a.scope_id); return true; } catch { return false; } })()) });
  });
  app.patch('/api/communities/:id/members/:userId', (req, res) => {
    const c = community(req.params.id);
    if (c.owner_id !== req.user.id) fail(403, 'Only the Tree owner can appoint Tree admins.');
    const target = membership(req.params.userId, c.id);
    if (target.role === 'owner') fail(400, 'Transfer ownership before changing the owner’s role.');
    if (!['admin', 'member'].includes(req.body.role)) fail(400, 'Choose admin or member.');
    run('UPDATE community_members SET role=? WHERE community_id=? AND user_id=?', req.body.role, c.id, req.params.userId);
    refresh(c.id); res.json({ ok: true });
  });
  app.post('/api/communities/:id/transfer', (req, res) => {
    const c = community(req.params.id);
    if (c.owner_id !== req.user.id) fail(403, 'Only the owner can transfer this Tree.');
    membership(req.body.user_id, c.id);
    if (req.body.user_id === req.user.id) fail(400, 'Choose another member to become the owner.');
    transaction(() => {
      run("UPDATE community_members SET role='admin' WHERE community_id=? AND user_id=?", c.id, req.user.id);
      run("UPDATE community_members SET role='owner' WHERE community_id=? AND user_id=?", c.id, req.body.user_id);
      run('UPDATE communities SET owner_id=? WHERE id=?', req.body.user_id, c.id);
    });
    refresh(c.id); res.json({ ok: true });
  });
  app.delete('/api/communities/:id/members/:userId', (req, res) => {
    const c = community(req.params.id);
    if (!communityAdmin(req.user.id, c.id)) fail(403, 'Only Tree admins can remove members.');
    const target = membership(req.params.userId, c.id);
    if (target.role === 'owner' || req.params.userId === req.user.id) fail(400, 'You cannot remove the owner or yourself.');
    if (target.role === 'admin' && c.owner_id !== req.user.id) fail(403, 'Only the owner can remove another Tree admin.');
    refresh(c.id);
    transaction(() => {
      run('DELETE FROM collection_members WHERE user_id=? AND subcommunity_id IN (SELECT id FROM subcommunities WHERE community_id=?)', req.params.userId, c.id);
      run('DELETE FROM group_members WHERE user_id=? AND group_id IN (SELECT id FROM groups WHERE community_id=?)', req.params.userId, c.id);
      run(`DELETE FROM scoped_admins WHERE user_id=? AND ((scope_type='subcommunity' AND scope_id IN (SELECT id FROM subcommunities WHERE community_id=?)) OR (scope_type='group' AND scope_id IN (SELECT id FROM groups WHERE community_id=?)))`, req.params.userId, c.id, c.id);
      run("UPDATE creation_requests SET status='cancelled',reviewed_by=?,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE community_id=? AND requester_id=? AND status='pending'",req.user.id,c.id,req.params.userId);
      run('DELETE FROM tree_join_requests WHERE community_id=? AND user_id=?',c.id,req.params.userId);
      run('DELETE FROM nest_invitations WHERE recipient_id=? AND group_id IN (SELECT id FROM groups WHERE community_id=?)',req.params.userId,c.id);
      run('DELETE FROM community_members WHERE community_id=? AND user_id=?', c.id, req.params.userId);
      run('UPDATE users SET last_community_id=NULL WHERE id=? AND last_community_id=?', req.params.userId, c.id);
    });
    res.json({ ok: true });
  });
  app.put('/api/admins/:type/:id/:userId', (req, res) => {
    const { type, id, userId } = req.params;
    if (!['subcommunity','group'].includes(type)) fail(400, 'Invalid admin scope.');
    const entity = type === 'group' ? group(id) : sub(id);
    membership(userId, entity.community_id);
    const canAssign = type === 'subcommunity' || !entity.subcommunity_id ? communityAdmin(req.user.id, entity.community_id) : subAdmin(req.user.id, sub(entity.subcommunity_id));
    if (!canAssign) fail(403, 'An admin of the parent space must assign this role.');
    const enabled = boolean(req.body.enabled, 'Admin assignment');
    if (enabled) {
      run('INSERT OR IGNORE INTO scoped_admins VALUES (?,?,?)', type, id, userId);
      if (type === 'group') { run('INSERT OR IGNORE INTO group_members(group_id,user_id) VALUES (?,?)', id, userId); joinParent(userId,entity); }
      else run('INSERT OR IGNORE INTO collection_members VALUES (?,?)',id,userId);
    } else run('DELETE FROM scoped_admins WHERE scope_type=? AND scope_id=? AND user_id=?', type, id, userId);
    refresh(entity.community_id); res.json({ ok: true });
  });
  const invitations=installInvitations({app,db,appUrl,testing:options.testing,transaction,membership,communityAdmin,groupAdmin,group,joinParent,refresh,refreshUser});
  const phoneDrafts=installPhoneDrafts({app,db,dataDir,family,membership,group,groupAdmin,transaction,refreshUser,testing:options.testing,now:options.testing&&options.phoneDraftNow?options.phoneDraftNow:Date.now,autoProcess:!(options.testing&&options.phoneDraftAutoProcess===false),notifyReady:(uid,id)=>notifyDevice(uid,{title:'Your phone text drafts are ready',body:'Open Churp to review and send them from your phone.',url:'/?phone_texts=1'},null,{channel:'phone-draft',messageId:id})});
  sms.installAuthenticated({family,membership,group,groupAdmin,invitations,notifySms:(uid,context)=>notifyDevice(uid,{title:'New phone text on Churp',body:'You have a new phone text.',url:'/?phone_texts=1'},{channel:'sms',sender_name:context.senderName,text:previewText(context.text)},{channel:'sms',messageId:context.id})});
  app.post('/api/groups/:id/join', (req, res) => {
    const g = visibleCircle(req.user.id, req.params.id);
    if (g.private && !groupAdmin(req.user.id, g) && !joined(req.user.id, g.id)) fail(403, 'A Nest admin must invite you.');
    transaction(() => {
      run('INSERT OR IGNORE INTO group_members(group_id,user_id,last_read) VALUES (?,?,?)', g.id, req.user.id, one('SELECT COALESCE(MAX(id),0) AS n FROM messages WHERE group_id=?', g.id).n);
      joinParent(req.user.id,g);
      run("UPDATE nest_invitations SET status='accepted' WHERE group_id=? AND recipient_id=? AND status='pending'",g.id,req.user.id);
    });
    refresh(g.community_id); res.json({ ok: true });
  });
  app.delete('/api/groups/:id/join', (req, res) => {
    const g = visibleCircle(req.user.id, req.params.id);
    run('DELETE FROM group_members WHERE group_id=? AND user_id=?', g.id, req.user.id);
    refresh(g.community_id); res.json({ ok: true });
  });
  app.patch('/api/groups/:id/membership', (req, res) => {
    const g = visibleCircle(req.user.id, req.params.id);
    const previous = joined(req.user.id, g.id);
    if (!previous) fail(403, 'Join this Nest first.');
    // Validate every field before writing any preferences.
    const mute = req.body.muted === undefined ? previous.muted : boolean(req.body.muted, 'Muted');
    const unread = req.body.marked_unread === undefined ? previous.marked_unread : boolean(req.body.marked_unread, 'Unread');
    if (req.body.pinned !== undefined) boolean(req.body.pinned, 'Pinned');
    if (req.body.pin_position !== undefined && (!Number.isSafeInteger(req.body.pin_position) || req.body.pin_position < 0)) fail(400, 'Invalid pinned position.');
    if (req.body.read_to !== undefined && (!Number.isSafeInteger(req.body.read_to) || req.body.read_to < 0)) fail(400, 'Invalid read position.');
    if (req.body.read_to !== undefined && req.body.marked_unread === true) fail(400, 'Choose read or unread.');
    if (req.body.pin_position !== undefined && previous.pin_position === null && req.body.pinned !== true) fail(400, 'Pin this Nest before changing its position.');
    let changed = false;
    transaction(() => {
      const preferences = run('UPDATE group_members SET muted=?,marked_unread=? WHERE group_id=? AND user_id=? AND (muted<>? OR marked_unread<>?)', mute, unread, g.id, req.user.id, mute, unread);
      changed = !!preferences.changes;
      if (req.body.pinned !== undefined || req.body.pin_position !== undefined) {
        const pins = all(`SELECT gm.group_id FROM group_members gm JOIN groups g ON g.id=gm.group_id
          WHERE gm.user_id=? AND g.community_id=? AND gm.pin_position IS NOT NULL ORDER BY gm.pin_position,g.id`, req.user.id, g.community_id).map(x => x.group_id);
        const old = pins.indexOf(g.id);
        if (old !== -1) pins.splice(old,1);
        if (req.body.pinned !== false) pins.splice(Math.min(req.body.pin_position ?? (old === -1 ? pins.length : old), pins.length),0,g.id);
        run('UPDATE group_members SET pin_position=NULL WHERE group_id=? AND user_id=?',g.id,req.user.id);
        pins.forEach((id,i) => run('UPDATE group_members SET pin_position=? WHERE group_id=? AND user_id=?',i,id,req.user.id));
        changed = true;
      }
      if (req.body.read_to !== undefined) {
        const max = one('SELECT COALESCE(MAX(id),0) AS n FROM messages WHERE group_id=?', g.id).n;
        const readTo = Math.min(max, req.body.read_to);
        const read = run('UPDATE group_members SET last_read=MAX(last_read,?),marked_unread=0 WHERE group_id=? AND user_id=? AND (last_read<? OR marked_unread<>0)',readTo,g.id,req.user.id,readTo);
        const seen = run('UPDATE notifications SET seen=1 WHERE user_id=? AND seen=0 AND message_id IN (SELECT id FROM messages WHERE group_id=? AND id<=?)', req.user.id, g.id, readTo);
        changed ||= !!read.changes || !!seen.changes;
      }
    });
    if (changed) refreshUser(req.user.id);
    res.json({ ok: true });
  });
  async function messagePage(req, sharedOnly = false) {
    const g = visibleCircle(req.user.id, req.params.id);
    if(sharedOnly && !joined(req.user.id,req.params.id))fail(403,'Join this Nest to view shared items.');
    const before = req.query.before === undefined ? Number.MAX_SAFE_INTEGER : Number(req.query.before);
    if (!Number.isSafeInteger(before) || before < 1) fail(400, 'Invalid message cursor.');
    const gm = encryptionRequired ? encryption.reader(req,g.id).gm : joined(req.user.id,g.id);
    if (!encryptionRequired && g.hide_history && !gm) return {messages:[],has_more:false};
    if (encryptionRequired && gm.share_history) {
      await encryption.nestHistory.shareManaged(g.id,req.user.id,before);
      encryption.reader(req,g.id);
    }
    const floor = !encryptionRequired && gm && !gm.share_history ? gm.joined_after : -1;
    const messages = all(`SELECT m.*,${encryptionRequired ? 'CASE WHEN m.deleted=0 THEN COALESCE(hg.ciphertext,m.ciphertext) END AS ciphertext,' : ''}${treeDisplayName('u','(SELECT community_id FROM groups WHERE id=m.group_id)')} AS name,u.avatar_id,u.bird_id,u.avatar_choice,u.avatar_style,${encryptionRequired ? "''" : 'CASE WHEN p.id>COALESCE(?,0) THEN p.body END'} AS parent_body,${encryptionRequired ? 'NULL' : `CASE WHEN p.id>COALESCE(?,0) THEN ${treeDisplayName('pu','(SELECT community_id FROM groups WHERE id=m.group_id)')} END`} AS parent_name,
      COALESCE(kh.public_key,ei.public_key) AS signer_key,COALESCE(m.signer_fingerprint,ei.fingerprint) AS signer_fingerprint,signer.name AS signer_name FROM messages m JOIN users u ON u.id=m.user_id
      LEFT JOIN e2ee_identities ei ON ei.user_id=m.encrypted_by LEFT JOIN e2ee_key_history kh ON kh.user_id=m.encrypted_by AND kh.fingerprint=m.signer_fingerprint LEFT JOIN users signer ON signer.id=m.encrypted_by
      LEFT JOIN messages p ON p.id=m.reply_to LEFT JOIN users pu ON pu.id=p.user_id
      ${encryptionRequired ? `JOIN group_members gm ON gm.group_id=m.group_id AND gm.user_id=?
        LEFT JOIN nest_history_grants hg ON hg.message_id=m.id AND hg.user_id=gm.user_id AND hg.edit_version=m.edit_version` : ''}
      WHERE m.group_id=? AND m.id<? AND m.id>? AND m.message_kind NOT IN ('poll_vote','rsvp_response','assignment_op','document_update')
      ${sharedOnly ? 'AND m.deleted=0' : ''}
      ${encryptionRequired ? 'AND m.e2ee_version=1 AND ' + nestAudience('m','gm') : ''}
      ORDER BY m.id DESC LIMIT 100`, ...(encryptionRequired ? [req.user.id] : [floor,floor]), g.id,before,floor).reverse();
    for (const m of messages) m.files = all('SELECT f.id,f.name,f.mime,f.size FROM files f JOIN message_files mf ON mf.file_id=f.id WHERE mf.message_id=?', m.id);
    return { messages, has_more: messages.length === 100 };
  }
  app.get('/api/groups/:id/messages', async (req, res) => res.json(await messagePage(req)));
  app.get('/api/groups/:id/shared', async (req, res) => res.json(await messagePage(req, true)));
  app.get('/api/groups/:id/members',(req,res)=>{
    const g=visibleCircle(req.user.id,req.params.id);if(!joined(req.user.id,g.id)&&!groupAdmin(req.user.id,g))fail(403,'Join this Nest to see its members.');
    res.json({members:all(`SELECT u.id,${treeDisplayName('u','cm.community_id')} AS name,u.username,u.avatar_id,u.avatar_choice,u.avatar_style,cm.role FROM group_members gm JOIN users u ON u.id=gm.user_id JOIN community_members cm ON cm.user_id=u.id AND cm.community_id=? WHERE gm.group_id=? ORDER BY name COLLATE NOCASE,u.id`,g.community_id,g.id)});
  });
  app.get('/api/groups/:id/threads/:messageId', async (req, res) => {
    const g = visibleCircle(req.user.id, req.params.id);
    const root = one('SELECT * FROM messages WHERE id=? AND group_id=?', req.params.messageId, req.params.id) || fail(404, 'Thread not found.');
    if(['poll_vote','rsvp_response','assignment_op','document_update'].includes(root.message_kind))fail(404,'Thread not found.');
    const rootId = root.reply_to || root.id;
    const gm = encryptionRequired ? encryption.reader(req,g.id).gm : joined(req.user.id,g.id);
    if (!encryptionRequired && g.hide_history && !gm) return res.json({messages:[]});
    if (encryptionRequired && gm.share_history) {
      await encryption.nestHistory.shareManaged(g.id,req.user.id,Number.MAX_SAFE_INTEGER,rootId);
      encryption.reader(req,g.id);
    }
    const floor = !encryptionRequired && gm && !gm.share_history ? gm.joined_after : -1;
    const messages = all(`SELECT m.*,${encryptionRequired ? 'CASE WHEN m.deleted=0 THEN COALESCE(hg.ciphertext,m.ciphertext) END AS ciphertext,' : ''}${treeDisplayName('u','(SELECT community_id FROM groups WHERE id=m.group_id)')} AS name,u.avatar_id,u.bird_id,u.avatar_choice,u.avatar_style,COALESCE(kh.public_key,ei.public_key) AS signer_key,COALESCE(m.signer_fingerprint,ei.fingerprint) AS signer_fingerprint,signer.name AS signer_name FROM messages m JOIN users u ON u.id=m.user_id
      LEFT JOIN e2ee_identities ei ON ei.user_id=m.encrypted_by LEFT JOIN e2ee_key_history kh ON kh.user_id=m.encrypted_by AND kh.fingerprint=m.signer_fingerprint LEFT JOIN users signer ON signer.id=m.encrypted_by
      ${encryptionRequired ? `JOIN group_members gm ON gm.group_id=m.group_id AND gm.user_id=?
        LEFT JOIN nest_history_grants hg ON hg.message_id=m.id AND hg.user_id=gm.user_id AND hg.edit_version=m.edit_version` : ''}
      WHERE m.group_id=? AND (m.id=? OR m.reply_to=?) AND m.id>?
      AND m.message_kind NOT IN ('poll_vote','rsvp_response','assignment_op','document_update') ${encryptionRequired ? 'AND m.e2ee_version=1 AND ' + nestAudience('m','gm') : ''} ORDER BY m.id LIMIT 500`, ...(encryptionRequired ? [req.user.id] : []), g.id,rootId,rootId,floor);
    for (const m of messages) m.files = all('SELECT f.id,f.name,f.mime,f.size FROM files f JOIN message_files mf ON mf.file_id=f.id WHERE mf.message_id=?', m.id);
    res.json({ messages });
  });
  async function sendNestMessage(req,{validateOnly=false}={}) {
    const messageKind=req.body.message_kind ?? 'chat';
    if(!['chat','poll','rsvp','assignments','document','sheet'].includes(messageKind))fail(400,'Choose a supported message type.');
    if(['poll','rsvp','assignments','document','sheet'].includes(messageKind) && (req.body.reply_to != null || req.body.files?.length))fail(400,'Post a poll, RSVP or assignment list directly in the Nest without attachments.');
    const g = visibleCircle(req.user.id, req.params.id);
    if (!joined(req.user.id, g.id)) fail(403, 'Join this Nest to send messages.');
    if (g.admin_only && !groupAdmin(req.user.id, g)) fail(403, 'Only admins can post or reply in this Nest.');
    if(encryptionRequired && req.body.body !== undefined)fail(400,'Message text must be encrypted on your device. Update the app before sending.');
    if(encryptionRequired && typeof req.body.clientId==='string'){
      const existing=one('SELECT * FROM messages WHERE client_id=?',req.recurringDelivery?`${req.body.clientId}:${req.recurringDelivery}`:req.body.clientId);
      if(existing){if(existing.group_id!==g.id || existing.user_id!==req.user.id || existing.message_kind!==messageKind || existing.ciphertext!==req.body.ciphertext)fail(409,'That encrypted message ID is already in use.');if(validateOnly)fail(409,'This message has already been sent.');return {id:existing.id};}
    }
    const checked=encryptionRequired ? await encryption.validateSend(req,g.id) : null;
    const assignmentSetup=messageKind==='assignments' ? await assignments.prepare(req,g.id) : null;
    const body = encryptionRequired ? '' : req.body.body ?? '';
    const files = req.body.files ?? [];
    const urgent = boolean(req.body.urgent ?? false, 'Urgent');
    if (typeof body !== 'string' || body.length > 10000) fail(400, 'Messages can contain up to 10,000 characters.');
    if (!Array.isArray(files) || files.length > 5 || files.some(id => typeof id !== 'string') || new Set(files).size !== files.length) fail(400, 'Attach up to five files.');
    if (!encryptionRequired && !body.trim() && !files.length) fail(400, 'Write a message or attach a file.');
    if(!encryptionRequired && ['document','sheet'].includes(messageKind) && !parseDocument(body,messageKind))fail(400,'Add valid document or sheet contents.');
    if (!encryptionRequired && messageKind==='poll' && !parsePoll(body))fail(400,'Add a valid poll title, questions and answer options.');
    const responseDeadline=messageKind==='rsvp' ? normalizedDeadline(req.body.response_deadline) : null;
    if(!encryptionRequired && messageKind==='rsvp' && (!parseRsvp(body) || parseRsvp(body).responseDeadline!==responseDeadline))fail(400,'Add valid event details and a matching response deadline.');
    for (const id of files) if (!one('SELECT 1 FROM files WHERE id=? AND user_id=?', id, req.user.id) || !req.recurringDelivery&&one('SELECT 1 FROM message_files WHERE file_id=?', id)) fail(400, 'An attachment is unavailable. Please upload it again.');
    let reply = req.body.reply_to ?? null;
    if (reply !== null) {
      if (!Number.isSafeInteger(reply)) fail(400, 'Invalid reply.');
      const parent = one('SELECT * FROM messages WHERE id=? AND group_id=?', reply, g.id);
      if (!parent || parent.deleted || ['poll_vote','rsvp_response','assignment_op','document_update'].includes(parent.message_kind)) fail(400, 'That message is no longer available to reply to.');
      if(encryptionRequired && !encryption.canRead(req.user.id,parent))fail(404,'You can only reply to a message you can read.');
      if(encryptionRequired && parent.reply_to)fail(400,'Reply to the visible root message of this thread.');
      reply = parent.reply_to || parent.id;
    }
    if(validateOnly)return {ok:true};
    let id;
    const recipients = all('SELECT user_id FROM group_members WHERE group_id=? AND user_id<>? AND muted=0', g.id, req.user.id);
    transaction(() => {
      if(checked)encryption.assertRoster(req,g.id,checked.rosterHash);
      if(group(g.id).admin_only && !groupAdmin(req.user.id,group(g.id)))fail(403,'Only admins can post or reply in this Nest.');
      id = Number(run('INSERT INTO messages(group_id,user_id,body,reply_to,urgent,ciphertext,client_id,encrypted_by,e2ee_version,recipient_hash,signer_fingerprint,self_encrypted) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', g.id, req.user.id, cleanMessageBody(body.trim(),messageKind), reply, urgent,
        checked?.ciphertext ?? null,checked ? req.recurringDelivery?`${checked.clientId}:${req.recurringDelivery}`:checked.clientId : null,checked ? req.user.id : null,checked ? 1 : 0,checked?.rosterHash ?? null,checked ? encryption.identity(req.user.id).fingerprint : null,checked?.rs.self_encrypted ? 1 : 0).lastInsertRowid);
      if(checked)encryption.recordRecipients(id,checked.rs);
      run('UPDATE messages SET message_kind=?,content_client_id=? WHERE id=?',messageKind,req.recurringDelivery?checked?.clientId||null:null,id);
      if(messageKind==='poll')run('INSERT INTO polls(message_id) VALUES (?)',id);
      if(messageKind==='rsvp')run('INSERT INTO rsvps(message_id,response_deadline) VALUES (?,?)',id,responseDeadline);
      if(assignmentSetup)assignments.create(id,assignmentSetup);
      if(['document','sheet'].includes(messageKind))run('INSERT INTO shared_documents(message_id,latest_id) VALUES (?,?)',id,id);
      for (const fid of files) run('INSERT INTO message_files VALUES (?,?)', id, fid);
      run('UPDATE group_members SET last_read=?,marked_unread=0 WHERE group_id=? AND user_id=?', id, g.id, req.user.id);
      for (const r of recipients) run('INSERT INTO notifications(user_id,message_id) VALUES (?,?)', r.user_id, id);
      req.scheduledStored?.({id});
    });
    refresh(g.community_id);
    for(const recipient of recipients)notifyDevice(recipient.user_id,{title:'New message on Churp',body:'You have a new message in a Nest you joined.',url:`/?community=${g.community_id}&group=${g.id}`},encryptionRequired?encryptedPreview(recipient.user_id,{sender:req.user,clientId:req.body.clientId,notificationPreviews:req.body.notificationPreviews},'nest',g.name):null,{channel:'nest',messageId:id});
    return {id};
  }
  app.post('/api/groups/:id/messages', rateLimit({windowMs:60000,limit:options.testing?1000:90,keyGenerator:req=>req.user.id,message:{error:'Please slow down and try again in a moment.'}}),async(req,res)=>res.status(201).json(await sendNestMessage(req)));

  const scheduling=installScheduling({app,db,dataDir,encryption,family,transaction,refreshUser,sendNest:sendNestMessage,sendPrivate:privateMessages.send,sms,invitations,testing:options.testing,autoProcess:!(options.testing&&options.schedulingAutoProcess===false),now:options.schedulingNow||(()=>Date.now()),notifyHold:(uid,entry)=>{const g=entry?.channel==='nest'?one('SELECT community_id FROM groups WHERE id=?',entry.target_id):null;notifyDevice(uid,{title:'A scheduled send needs review',body:'Open its conversation to review the scheduled message.',url:entry?.channel==='private'?`/?conversation=${entry.target_id}`:g?`/?community=${g.community_id}&group=${entry.target_id}`:'/'});}});
  app.patch('/api/messages/:id', (req, res) => {
    const m = one('SELECT * FROM messages WHERE id=? AND deleted=0', req.params.id) || fail(404, 'Message not found.');
    const g = visibleCircle(req.user.id, m.group_id);
    if(['assignment_op','document_update'].includes(m.message_kind))fail(400,'Manage assignments from the shared list.');
    if (m.user_id !== req.user.id && !groupAdmin(req.user.id, g)) fail(403, 'Only the author or a Nest admin can change urgency.');
    if (!joined(req.user.id, g.id) || (g.admin_only && !groupAdmin(req.user.id,g))) fail(403, 'Posting permissions are required to change urgency.');
    run('UPDATE messages SET urgent=? WHERE id=?', boolean(req.body.urgent, 'Urgent'), m.id);
    refresh(g.community_id); res.json({ ok: true });
  });
  function editableMessage(req) {
    const m=one('SELECT * FROM messages WHERE id=? AND deleted=0',req.params.id) || fail(404,'Message not found.');
    const g=visibleCircle(req.user.id,m.group_id);
    if(m.user_id!==req.user.id && !(m.message_kind==='rsvp' && groupAdmin(req.user.id,g)))fail(403,'You can only edit your own messages.');
    if(!['chat','rsvp'].includes(m.message_kind))fail(400,'Only message text can be edited. Polls and answers cannot be changed here.');
    if(!joined(req.user.id,g.id) || (m.message_kind==='chat' && g.admin_only && !groupAdmin(req.user.id,g)))fail(403,'Posting permissions are required to edit this message.');
    if(encryptionRequired && (!m.e2ee_version || !encryption.canRead(req.user.id,m)))fail(404,'This message is not available to edit.');
    return {m,g};
  }
  app.get('/api/messages/:id/e2ee/edit-roster',(req,res)=>{
    const {m}=editableMessage(req);encryption.device(req);
    res.json({...encryption.editRoster(req,m),edit_version:m.edit_version});
  });
  app.put('/api/messages/:id/content',rateLimit({windowMs:60_000,limit:options.testing ? 1000 : 60,keyGenerator:req=>req.user.id,message:{error:'Please wait a moment before editing again.'}}),async(req,res)=>{
    const {m,g}=editableMessage(req),version=req.body.expectedVersion;
    if(!Number.isSafeInteger(version) || version<0)fail(400,'A message version is required.');
    if(encryptionRequired && req.body.body!==undefined)fail(400,'Edited message text must be encrypted on your device.');
    if(encryptionRequired && req.body.clientId===m.edit_client_id && req.body.ciphertext===m.ciphertext && m.edit_version===version+1)return res.json({ok:true,edit_version:m.edit_version});
    if(m.edit_version!==version)fail(409,'This message changed on another device. Close this editor and reopen it to see the latest text.');
    const checked=encryptionRequired ? await encryption.validateEdit(req,m) : null;
    const body=encryptionRequired ? '' : req.body.body;
    const responseDeadline=m.message_kind==='rsvp' ? normalizedDeadline(req.body.response_deadline) : null;
    if(!encryptionRequired && m.message_kind==='rsvp' && (!parseRsvp(body) || parseRsvp(body).responseDeadline!==responseDeadline))fail(400,'Add valid event details and a matching response deadline.');
    const attached=one('SELECT COUNT(*) AS n FROM message_files WHERE message_id=?',m.id).n;
    if(!encryptionRequired && (typeof body!=='string' || body.length>10000 || (!body.trim() && !attached)))fail(400,'Write a message of up to 10,000 characters, or keep an attachment.');
    transaction(()=>{
      const fresh=editableMessage(req).m;
      if(fresh.edit_version!==version)fail(409,'This message changed while you were editing. Close this editor and try again.');
      if(checked){
        const rs=encryption.assertEditRoster(req,fresh,checked.rosterHash);
        const reused=one('SELECT id FROM messages WHERE client_id=? OR edit_client_id=?',checked.clientId,checked.clientId);
        if(reused)fail(409,'That encrypted edit ID is already in use.');
        run("UPDATE messages SET content_client_id=NULL,body='',ciphertext=?,edit_client_id=?,encrypted_by=?,recipient_hash=?,signer_fingerprint=?,self_encrypted=? WHERE id=?",checked.ciphertext,checked.clientId,req.user.id,checked.rosterHash,encryption.identity(req.user.id).fingerprint,rs.self_encrypted ? 1 : 0,m.id);
        run('DELETE FROM e2ee_recipients WHERE message_id=?',m.id);encryption.recordRecipients(m.id,rs);
      }else run('UPDATE messages SET body=? WHERE id=?',body.trim(),m.id);
      if(m.message_kind==='rsvp')run('UPDATE rsvps SET response_deadline=? WHERE message_id=?',responseDeadline,m.id);
      run("UPDATE messages SET edit_version=edit_version+1,edited_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",m.id);
    });
    refresh(g.community_id);res.json({ok:true,edit_version:version+1});
  });
  app.delete('/api/messages/:id', (req, res) => {
    const m = one('SELECT * FROM messages WHERE id=?', req.params.id) || fail(404, 'Message not found.');
    const g = visibleCircle(req.user.id, m.group_id);
    if(['assignment_op','document_update'].includes(m.message_kind))fail(400,'Manage assignments from the shared list.');
    if (m.user_id !== req.user.id) fail(403, 'You can only delete your own messages.');
    transaction(() => {
      run("UPDATE messages SET deleted=1,body='',ciphertext=NULL WHERE id=?", m.id);
      run('DELETE FROM message_reactions WHERE nest_message_id=?',m.id);
      if(m.message_kind==='poll'){
        run("UPDATE messages SET deleted=1,body='',ciphertext=NULL WHERE reply_to=? AND message_kind='poll_vote'",m.id);
        run('DELETE FROM poll_votes WHERE poll_id=?',m.id);
      }
      if(m.message_kind==='rsvp'){
        run("UPDATE messages SET deleted=1,body='',ciphertext=NULL WHERE reply_to=? AND message_kind='rsvp_response'",m.id);
        run('DELETE FROM rsvp_responses WHERE event_id=?',m.id);
      }
      if(['document','sheet'].includes(m.message_kind)){run("UPDATE messages SET deleted=1,body='',ciphertext=NULL WHERE reply_to=? AND message_kind='document_update'",m.id);run('DELETE FROM shared_documents WHERE message_id=?',m.id);}
      if(m.message_kind==='assignments'){
        run("UPDATE messages SET deleted=1,body='',ciphertext=NULL WHERE reply_to=? AND message_kind='assignment_op'",m.id);
        run('DELETE FROM assignment_lists WHERE message_id=?',m.id);
      }
      run('DELETE FROM message_files WHERE message_id=?', m.id);
      run('DELETE FROM notifications WHERE message_id=?', m.id);
    });
    refresh(g.community_id); res.json({ ok: true });
  });
  const upload = multer({ dest: uploadDir, limits: { fileSize: 15 * 1024 * 1024, files: 1, fields: 0 } });
  app.post('/api/uploads', rateLimit({ windowMs: 3600_000, limit: options.testing ? 1000 : 100, keyGenerator: req => req.user.id, message: { error: 'Upload limit reached. Please try again later.' } }), upload.single('file'), (req, res) => {
    if (!req.file) fail(400, 'Choose a file to upload.');
    const file = req.file;
    if(one('SELECT deleted_at FROM users WHERE id=?',req.user.id)?.deleted_at){run('INSERT OR IGNORE INTO account_file_cleanup VALUES (?)',file.filename);fail(401,'This account is no longer available.');}
    // Only recognized raster formats render inline. All other uploads download as attachments.
    const header = Buffer.alloc(16);
    const fd = openSync(file.path, 'r');
    try { readSync(fd, header, 0, 16, 0); } finally { closeSync(fd); }
    let mime = 'application/octet-stream';
    if (header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) mime = 'image/png';
    else if (header[0] === 255 && header[1] === 216 && header[2] === 255) mime = 'image/jpeg';
    else if (['GIF87a','GIF89a'].includes(header.toString('ascii',0,6))) mime = 'image/gif';
    else if (header.toString('ascii',0,4) === 'RIFF' && header.toString('ascii',8,12) === 'WEBP') mime = 'image/webp';
    const id = randomUUID();
    run('INSERT INTO files(id,user_id,name,disk_name,mime,size,created_at) VALUES (?,?,?,?,?,?,?)', id, req.user.id, file.originalname.slice(0,200), file.filename, mime, file.size, Date.now());
    res.status(201).json({ file: { id, name: file.originalname.slice(0,200), mime, size: file.size } });
  });
  app.get('/api/files/:id', (req, res) => {
    const f = one('SELECT * FROM files WHERE id=?', req.params.id) || fail(404, 'File not found.');
    let allowed = f.user_id === req.user.id;
    const privateAttached=!!one('SELECT 1 FROM private_message_files WHERE file_id=?',f.id),references=all('SELECT m.* FROM message_files mf JOIN messages m ON m.id=mf.message_id WHERE mf.file_id=? AND m.deleted=0',f.id);
    if(privateAttached||references.length)allowed=false;
    for(const attached of references){try{const nest=visibleCircle(req.user.id,attached.group_id);if(encryptionRequired?!!f.encrypted&&encryption.canRead(req.user.id,attached):(joined(req.user.id,nest.id)?.share_history || !nest.hide_history || attached.id>(joined(req.user.id,nest.id)?.joined_after ?? Infinity)))allowed=true;}catch{}}
    if(!allowed&&f.encrypted&&privateMessages.canReadFile(req.user.id,f.id))allowed=true;
    if (!allowed && one('SELECT 1 FROM users WHERE avatar_id=?', f.id)) allowed = true;
    if (!allowed) for (const c of all('SELECT id FROM communities WHERE avatar_id=?', f.id)) if (one('SELECT 1 FROM community_members WHERE community_id=? AND user_id=?', c.id, req.user.id)) allowed = true;
    if (!allowed) for (const s of all('SELECT community_id FROM subcommunities WHERE avatar_id=?', f.id)) if (one('SELECT 1 FROM community_members WHERE community_id=? AND user_id=?', s.community_id, req.user.id)) allowed = true;
    if (!allowed) for (const g of all('SELECT id FROM groups WHERE avatar_id=?', f.id)) { try { visibleCircle(req.user.id, g.id); allowed = true; } catch { /* no access */ } }
    if (!allowed) for (const r of all("SELECT * FROM creation_requests WHERE json_extract(payload,'$.avatar_id')=?",f.id)) if (canReview(req.user.id,r)) allowed=true;
    if (!allowed) fail(404, 'File not found.');
    res.type(imageTypes.has(f.mime) ? f.mime : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${imageTypes.has(f.mime) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name).replaceAll("'", '%27')}`);
    res.sendFile(join(uploadDir, f.disk_name));
  });
  app.get('/api/notifications', (req, res) => res.json({ notifications: all(`SELECT n.id,n.seen,${encryptionRequired ? "''" : 'm.body'} AS body,m.created_at,m.group_id,m.id AS message_id,${treeDisplayName('u','g.community_id')} AS sender,g.name AS group_name,g.community_id
    FROM notifications n JOIN messages m ON m.id=n.message_id JOIN users u ON u.id=m.user_id
    JOIN groups g ON g.id=m.group_id
    JOIN group_members gm ON gm.group_id=g.id AND gm.user_id=n.user_id
    JOIN community_members cm ON cm.community_id=g.community_id AND cm.user_id=n.user_id
    WHERE n.user_id=? AND m.deleted=0 ${encryptionRequired ? 'AND m.e2ee_version=1 AND m.id>gm.joined_after AND EXISTS(SELECT 1 FROM e2ee_recipients er WHERE er.message_id=m.id AND er.user_id=n.user_id)' : ''} ORDER BY n.id DESC LIMIT 80`, req.user.id) }));
  app.patch('/api/notifications', (req, res) => { const r = run('UPDATE notifications SET seen=1 WHERE user_id=? AND seen=0', req.user.id); if (r.changes) refreshUser(req.user.id); res.json({ ok: true }); });
  app.post('/api/push/subscribe', (req, res) => {
    if (!pushEnabled) fail(503, 'Push notifications need VAPID configuration. Nest unread indicators are available.');
    const s = req.body.subscription;
    if (!s || typeof s.endpoint !== 'string' || s.endpoint.length > 2048 || typeof s.keys?.p256dh !== 'string' || typeof s.keys?.auth !== 'string') fail(400, 'Invalid push subscription.');
    let url; try { url = new URL(s.endpoint); } catch { fail(400, 'Invalid push endpoint.'); }
    const host = url.hostname;
    const allowedHosts = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com', 'wns2-par02p.notify.windows.com'];
    if (url.protocol !== 'https:' || url.port || url.username || url.password || !(allowedHosts.includes(host) || host.endsWith('.notify.windows.com') || host.endsWith('.push.apple.com') || host.endsWith('.push.services.mozilla.com'))) fail(400, 'Unsupported push provider.');
    if(one('SELECT 1 FROM push_subscriptions WHERE endpoint=? AND user_id<>?',s.endpoint,req.user.id))run('DELETE FROM push_presence WHERE endpoint=?',s.endpoint);
    run('INSERT INTO push_subscriptions VALUES (?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,subscription=excluded.subscription', s.endpoint, req.user.id, JSON.stringify(s));
    res.json({ ok: true });
  });
  app.post('/api/push/presence',(req,res)=>{
    const {endpoint,client_id,visible}=req.body;
    if(typeof endpoint!=='string'||typeof client_id!=='string'||!/^[0-9a-f-]{36}$/i.test(client_id)||typeof visible!=='boolean')fail(400,'Invalid device presence.');
    if(!one('SELECT 1 FROM push_subscriptions WHERE endpoint=? AND user_id=?',endpoint,req.user.id))fail(404,'Device subscription not found.');
    const time=options.testing&&options.pushNow?options.pushNow():Date.now();
    run('DELETE FROM push_presence WHERE visible_until<=?',time);
    if(visible)run('INSERT INTO push_presence VALUES (?,?,?) ON CONFLICT(endpoint,client_id) DO UPDATE SET visible_until=excluded.visible_until',endpoint,client_id,time+45000);
    else run('DELETE FROM push_presence WHERE endpoint=? AND client_id=?',endpoint,client_id);
    res.json({ok:true});
  });
  app.delete('/api/push/subscribe', (req, res) => {
    if (typeof req.body.endpoint === 'string') run('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?', req.body.endpoint, req.user.id);
    res.json({ ok: true });
  });
  app.use('/api', (req, res) => res.status(404).json({ error: 'This endpoint does not exist.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof multer.MulterError) return res.status(400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'Each file must be 15 MB or smaller.' : 'Upload one file at a time.' });
    const status = error.status || 500;
    if (status === 500) console.error('Request failed:', error.message);
    res.status(status).json({ error: status === 500 ? 'Something went wrong. Please try again.' : error.message });
  });
  if (production && existsSync(resolve('dist/index.html'))) {
    app.use(express.static(resolve('dist'), { setHeaders: (res, path) => { if (path.endsWith('/index.html') || path.endsWith('/sw.js') || path.endsWith('/push-preview.js')) res.setHeader('Cache-Control','no-store'); } }));
    app.get('/{*path}', (req, res) => { res.setHeader('Cache-Control','no-store'); res.sendFile(resolve('dist/index.html')); });
  }
  return { app, db, sms, phoneDrafts, scheduling, calendars, push, close: () => { reports.close();calendars.close(); nativePush.close();accountDeletion.close();appleAuth.close();phoneDrafts.close();push.close();scheduling.close();sms.close(); for (const set of streams.values()) for (const res of set) res.end(); db.close(); } };
}

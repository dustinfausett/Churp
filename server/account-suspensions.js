import {reportingWindow} from './admin-periods.js';
import {randomUUID} from 'node:crypto';
import {keyVault} from './key-vault.js';

export function accountSuspensions(db,dataDir){
 db.exec(`CREATE TABLE IF NOT EXISTS account_suspensions(
  id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  admin_id TEXT NOT NULL,report_id TEXT,contents TEXT NOT NULL,created_at INTEGER NOT NULL,
  until_at INTEGER,lifted_at INTEGER,lifted_by TEXT
 );
 CREATE INDEX IF NOT EXISTS account_suspensions_account ON account_suspensions(user_id,created_at DESC);`);
 const one=(sql,...args)=>db.prepare(sql).get(...args),run=(sql,...args)=>db.prepare(sql).run(...args);
 let protectedVault;
 const existing=!!one('SELECT 1 FROM account_suspensions LIMIT 1');
 const vault=()=>protectedVault??=keyVault(dataDir,existing);
 if(existing)vault();
 const active=id=>one(`SELECT * FROM account_suspensions WHERE user_id=? AND lifted_at IS NULL
  AND (until_at IS NULL OR until_at>?) ORDER BY created_at DESC LIMIT 1`,id,Date.now());
 const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
 const decode=row=>JSON.parse(vault().open('account-suspension',row.id,row.contents));
 function assertAllowed(id){
  const row=active(id);
  if(!row)return;
  const end=row.until_at?new Intl.DateTimeFormat('en-US',{dateStyle:'long',timeStyle:'short',timeZone:'America/Denver'}).format(row.until_at)+' Mountain Time.':'No end date is set.';
  fail(403,`This account is suspended. ${decode(row).message} ${row.until_at?'Access returns '+end:end}`);
 }
 function install({app,isPlatformAdmin,transaction,endSessions,refreshUser}){
  function admin(req,res,next){
   res.set('Cache-Control','private, no-store');
   if(!isPlatformAdmin(req.user.id))fail(403,'Churp platform admin access is required.');
   next();
  }
  function target(req){
   const user=one('SELECT id,name,username,first_name,last_name FROM users WHERE id=? AND deleted_at IS NULL',req.params.id);
   if(!user)fail(404,'This account is no longer available.');
   return user;
  }
  function visible(row){
   const {contents,...rest}=row;
   return {...rest,...decode(row)};
  }
  app.get('/api/admin/users/:id/suspension',admin,(req,res)=>{
   const user=target(req),current=active(user.id);
   const history=db.prepare(`SELECT s.*,a.name AS admin_name,l.name AS lifted_by_name FROM account_suspensions s
     LEFT JOIN users a ON a.id=s.admin_id LEFT JOIN users l ON l.id=s.lifted_by
     WHERE s.user_id=? ORDER BY s.created_at DESC,s.id DESC LIMIT 50`).all(user.id).map(visible);
   res.json({user,current:current?visible(current):null,history});
  });
  app.post('/api/admin/users/:id/suspension',admin,(req,res)=>{
   const user=target(req);
   if(isPlatformAdmin(user.id))fail(409,'Remove platform-admin rights before suspending this account.');
   const {reason,message,duration,reportId}=req.body;
   if(typeof reason!=='string'||!reason.trim()||reason.length>2000||typeof message!=='string'||!message.trim()||message.length>2000){
    fail(400,'Enter an internal reason and a message for the user, each up to 2,000 characters.');
   }
   const time=Date.now(),periods={'7_days':7,'30_days':30,'90_days':90,'180_days':180};
   let until=null;
   if(duration==='custom'){
    const day=req.body.endDate;
    const parsed=typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)?new Date(day+'T00:00:00Z'):null;
    if(!parsed||!Number.isFinite(+parsed)||parsed.toISOString().slice(0,10)!==day)fail(400,'Choose a future end date.');
    until=reportingWindow(+parsed+12*3600000,'day').current[0];
    if(until<=time)fail(400,'Choose a future end date.');
   }else if(duration!=='indefinite'){
    if(!Object.hasOwn(periods,duration))fail(400,'Choose a suspension duration.');
    until=time+periods[duration]*86400000;
   }
   if(reportId!=null&&!one('SELECT 1 FROM safety_reports WHERE id=? AND sender_id=?',reportId,user.id))fail(400,'This report is for a different account.');
   const id=randomUUID();
   transaction(()=>{
    if(active(user.id))fail(409,'This account is already suspended. Lift the suspension before replacing it.');
    run('INSERT INTO account_suspensions VALUES (?,?,?,?,?,?,?,NULL,NULL)',id,user.id,req.user.id,reportId??null,
     vault().seal('account-suspension',id,JSON.stringify({reason:reason.trim(),message:message.trim()})),time,until);
    run('DELETE FROM sessions WHERE user_id=?',user.id);
    run('DELETE FROM temporary_passwords WHERE user_id=?',user.id);
   });
   refreshUser(user.id);endSessions(user.id);
   res.status(201).json({id,until});
  });
  app.post('/api/admin/users/:id/suspension/lift',admin,(req,res)=>{
   const user=target(req),row=active(user.id);
   if(!row||row.id!==req.body.suspensionId)fail(409,'The active suspension changed. Refresh before lifting it.');
   run('UPDATE account_suspensions SET lifted_at=?,lifted_by=? WHERE id=?',Date.now(),req.user.id,row.id);
   refreshUser(user.id);res.json({ok:true});
  });
 }
 return {active,assertAllowed,install};
}

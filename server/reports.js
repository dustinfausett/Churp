import {reportingWindow} from './admin-periods.js';
import {randomUUID} from 'node:crypto';
import {rateLimit} from 'express-rate-limit';
import {keyVault} from './key-vault.js';
import * as enc from '../shared/encryption.js';
import {reportReasons,reportStatuses} from '../shared/reports.js';
export function installReports({app,db,dataDir,encryption,encryptionRequired,family,visibleCircle,joined,transaction,refresh,refreshUser,now=Date.now,autoArchive=true}){
 const one=(s,...a)=>db.prepare(s).get(...a),all=(s,...a)=>db.prepare(s).all(...a),run=(s,...a)=>db.prepare(s).run(...a),fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
 db.exec(`CREATE TABLE IF NOT EXISTS report_reviewers(user_id TEXT PRIMARY KEY REFERENCES users(id));
 CREATE TABLE IF NOT EXISTS report_config(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS report_identity(id INTEGER PRIMARY KEY CHECK(id=1),public_key TEXT NOT NULL,fingerprint TEXT NOT NULL,encrypted_private TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS safety_reports(id TEXT PRIMARY KEY,reporter_id TEXT NOT NULL REFERENCES users(id),sender_id TEXT NOT NULL REFERENCES users(id),channel TEXT NOT NULL,message_id INTEGER NOT NULL,community_id TEXT REFERENCES communities(id) ON DELETE SET NULL,reason TEXT NOT NULL,contents TEXT NOT NULL,source_hash TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open',version INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS safety_report_sender ON safety_reports(sender_id,status,created_at);
 CREATE TABLE IF NOT EXISTS report_correspondence(
  id TEXT PRIMARY KEY,report_id TEXT NOT NULL REFERENCES safety_reports(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('reviewer','reporter')),
  contents TEXT NOT NULL,created_at INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS report_correspondence_thread ON report_correspondence(report_id,created_at,id);
 CREATE INDEX IF NOT EXISTS safety_report_scope ON safety_reports(community_id,status,created_at);
 CREATE TABLE IF NOT EXISTS report_audit(id INTEGER PRIMARY KEY,report_id TEXT NOT NULL REFERENCES safety_reports(id),actor_id TEXT NOT NULL REFERENCES users(id),event TEXT NOT NULL,created_at INTEGER NOT NULL);`);
 transaction(()=>{
  if(!one("SELECT 1 FROM pragma_table_info('safety_reports') WHERE name='closed_at'")){
   db.exec('ALTER TABLE safety_reports ADD COLUMN closed_at INTEGER; ALTER TABLE safety_reports ADD COLUMN archived_at INTEGER');
   run("UPDATE safety_reports SET closed_at=updated_at WHERE status IN ('resolved','dismissed')");
  }
  db.exec("CREATE INDEX IF NOT EXISTS safety_report_archive_due ON safety_reports(closed_at) WHERE archived_at IS NULL AND status IN ('resolved','dismissed')");
 });
 const terminal=status=>status==='resolved'||status==='dismissed';
 const dayStart=time=>reportingWindow(time,'day').current[0];
 const flagArchived=(time=now())=>{
  const midnight=dayStart(time);
  return run(`UPDATE safety_reports SET archived_at=?,version=version+1
    WHERE archived_at IS NULL AND status IN ('resolved','dismissed') AND closed_at<?`,midnight,midnight).changes;
 };
 flagArchived();
 let archiveTimer;
 function scheduleArchive(){
  const time=now(),next=dayStart(dayStart(time)+26*3600000);
  archiveTimer=setTimeout(()=>{
   try{if(flagArchived())refresh();}
   catch(error){console.error('Could not archive safety reports:',error.message);}
   scheduleArchive();
  },Math.max(1,next-time));
  archiveTimer.unref();
 }
 if(autoArchive)scheduleArchive();
 // Bind the already established operator once to an immutable account ID.
 // Renaming or reusing a username cannot inherit moderation privileges.
 if(!one("SELECT 1 FROM report_config WHERE key='operator_initialized'")){
  const operator=one("SELECT id FROM users WHERE username='dustin' AND deleted_at IS NULL");
  if(operator)transaction(()=>{run('INSERT OR IGNORE INTO report_reviewers VALUES (?)',operator.id);run("INSERT INTO report_config VALUES ('operator_initialized','1')");});
 }
 const vault=keyVault(dataDir,!!one('SELECT 1 FROM report_identity')||!!one('SELECT 1 FROM e2ee_managed_keys')||!!one('SELECT 1 FROM report_correspondence LIMIT 1'));
 let preparing;
 async function identity(){let row=one('SELECT * FROM report_identity WHERE id=1');if(row)return row;if(!preparing)preparing=(async()=>{const keys=await enc.generateIdentity('Churp safety reports');transaction(()=>{if(!one('SELECT 1 FROM report_identity'))run('INSERT INTO report_identity VALUES (1,?,?,?)',keys.publicKey,keys.fingerprint,vault.seal('safety-reports',keys.fingerprint,keys.privateKey.armor()));});return one('SELECT * FROM report_identity WHERE id=1');})().finally(()=>preparing=null);return preparing;}
 const platform=uid=>!!one('SELECT 1 FROM report_reviewers rr JOIN users u ON u.id=rr.user_id WHERE rr.user_id=? AND u.deleted_at IS NULL',uid);
 const canReview=(uid,r)=>platform(uid)||!!r.community_id&&!!one("SELECT 1 FROM community_members WHERE community_id=? AND user_id=? AND role IN ('owner','admin')",r.community_id,uid);
 const reviewable=(uid,archived=false)=>all(`SELECT * FROM safety_reports WHERE archived_at IS ${archived?'NOT NULL':'NULL'} ORDER BY CASE WHEN status IN ('open','in_review') THEN 0 ELSE 1 END,created_at DESC,id`).filter(r=>canReview(uid,r));
 const summary=uid=>({platform_admin:platform(uid),can_review:platform(uid)||!!one("SELECT 1 FROM community_members WHERE user_id=? AND role IN ('owner','admin')",uid),pending:reviewable(uid).filter(r=>['open','in_review'].includes(r.status)).length});
 const audit=(r,uid,event)=>run('INSERT INTO report_audit(report_id,actor_id,event,created_at) VALUES (?,?,?,?)',r.id,uid,event,Date.now());
 const unpack=r=>JSON.parse(vault.open('safety-report',r.id,r.contents));
 function access(req,channel,id){
  if(!['nest','private'].includes(channel)||!Number.isSafeInteger(id)||id<1)fail(400,'Choose a valid message.');encryption.device(req);
  if(channel==='nest'){
   const m=one("SELECT * FROM messages WHERE id=? AND deleted=0 AND message_kind IN ('chat','poll','rsvp','assignments','document','sheet')",id)||fail(404,'Message not found.'),g=visibleCircle(req.user.id,m.group_id);
   if(!joined(req.user.id,g.id)||(encryptionRequired&&!encryption.canRead(req.user.id,m)))fail(404,'Message not found.');
   return {m,source:m.ciphertext,signer:m.encrypted_by||m.user_id,trees:all('SELECT id,name FROM communities WHERE id=? AND archived_at IS NULL',g.community_id),location:g.name,treeName:one('SELECT name FROM communities WHERE id=?',g.community_id)?.name};
  }
  const m=one('SELECT * FROM private_messages WHERE id=?',id)||fail(404,'Message not found.'),c=one('SELECT * FROM private_conversations WHERE id=?',m.conversation_id),participant=[c.user_low,c.user_high].includes(req.user.id),guardian=!participant&&family.viewChild(req.user.id,c,req.query.child_id)&&one('SELECT 1 FROM private_message_readers WHERE message_id=? AND user_id=?',id,req.user.id);
  if(!guardian&&(!participant||m.deleted||m.removed_by||!family.participantCanRead(req.user.id,c,m)))fail(404,'Message not found.');
  if(!one('SELECT 1 FROM private_message_readers WHERE message_id=? AND user_id=?',id,req.user.id))fail(404,'Message not found.');
  const copy=one('SELECT ciphertext FROM private_delivery_copies WHERE message_id=? AND user_id=?',id,req.user.id)||one('SELECT ciphertext FROM private_guardian_copies WHERE message_id=? AND parent_id=?',id,req.user.id);
  const trees=all(`SELECT c.id,c.name FROM communities c JOIN community_members a ON a.community_id=c.id AND a.user_id=? JOIN community_members b ON b.community_id=c.id AND b.user_id=? JOIN community_members r ON r.community_id=c.id AND r.user_id=? WHERE c.archived_at IS NULL ORDER BY c.name`,c.user_low,c.user_high,req.user.id);
  return {m,c,guardian,source:copy?.ciphertext||m.ciphertext,signer:m.user_id,trees,location:'Private conversation'};
 }
 const limited=rateLimit({windowMs:15*60000,limit:20,keyGenerator:req=>req.user.id,message:{error:'Please wait before submitting more reports.'}});
 app.get('/api/reports/context/:channel/:id',async(req,res)=>{const a=access(req,req.params.channel,Number(req.params.id)),key=await identity();access(req,req.params.channel,Number(req.params.id));res.json({public_key:key.public_key,trees:a.trees,can_block:!a.guardian&&a.m.user_id!==req.user.id,sender_name:one('SELECT name FROM users WHERE id=?',a.m.user_id)?.name});});
 app.post('/api/reports/:id/correspondence',limited,sendCorrespondence);
 app.post('/api/reports/:channel/:id',limited,async(req,res)=>{
  const {channel}=req.params,id=Number(req.params.id),a=access(req,channel,id),{reason,details='',consent,community_id=null,ciphertext}=req.body;
  if(consent!==true)fail(400,'Confirm sharing this selected message with the reviewers.');
  if(!reportReasons.some(r=>r.id===reason)||typeof details!=='string'||details.length>2000)fail(400,'Choose a reason and keep details under 2,000 characters.');
  if(community_id!==null&&!a.trees.some(t=>t.id===community_id))fail(403,'Choose a shared Tree offered for this report.');
  if(!one('SELECT 1 FROM report_reviewers rr JOIN users u ON u.id=rr.user_id WHERE u.deleted_at IS NULL'))fail(503,'Churp review is awaiting setup. Contact churptree@gmail.com.');
  let value,sourceHash;
  try{if(typeof ciphertext!=='string'||ciphertext.length>800000)throw Error();sourceHash=await enc.encryptedContentsHash(a.source);if(await enc.encryptedContentsHash(ciphertext)!==sourceHash)throw Error();const key=await identity(),signer=one('SELECT public_key FROM e2ee_key_history WHERE user_id=? AND fingerprint=?',a.signer,a.m.signer_fingerprint)?.public_key||encryption.identity(a.signer)?.public_key;value=await enc.open(await enc.readPrivate(vault.open('safety-reports',key.fingerprint,key.encrypted_private)),signer,ciphertext);if(typeof value.body!=='string'||value.body.length>10000)throw Error();}catch{fail(400,'The selected message could not be verified. Reopen it and try again.');}
  const reportId=randomUUID(),now=Date.now();
  transaction(()=>{const fresh=access(req,channel,id);if(fresh.source!==a.source)fail(409,'This message changed. Reopen it before reporting.');if(community_id!==null&&!fresh.trees.some(t=>t.id===community_id))fail(403,'Tree access changed. Reopen the report.');
   if(one("SELECT 1 FROM safety_reports WHERE reporter_id=? AND channel=? AND message_id=? AND source_hash=? AND status IN ('open','in_review')",req.user.id,channel,id,sourceHash))fail(409,'You already have an open report for this message.');
   // Never persist message keys, original ciphertext, attachment descriptors or other chat history.
   const contents={consent:{version:1,shared_with_churp:true,tree_id:community_id,tree_name:a.trees.find(t=>t.id===community_id)?.name||null},body:value.body,content_type:value.contentType||'chat',details,location:a.location,tree_name:a.treeName||null,sent_at:a.m.created_at,edit_version:a.m.edit_version||0,attachment_count:Array.isArray(value.attachments)?value.attachments.length:0,review_note:'',action:'none'};
   run('INSERT INTO safety_reports(id,reporter_id,sender_id,channel,message_id,community_id,reason,contents,source_hash,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',reportId,req.user.id,a.m.user_id,channel,id,community_id,reason,vault.seal('safety-report',reportId,JSON.stringify(contents)),sourceHash,now,now);audit({id:reportId},req.user.id,'submitted');
  });refresh();res.status(201).json({id:reportId,status:'open'});
 });
 app.post('/api/reports/block/:channel/:id',limited,(req,res)=>{const a=access(req,req.params.channel,Number(req.params.id));if(a.guardian||a.m.user_id===req.user.id)fail(400,'Use family protection to block your child’s conversation.');transaction(()=>{const [low,high]=[req.user.id,a.m.user_id].sort();let c=one('SELECT * FROM private_conversations WHERE user_low=? AND user_high=?',low,high);if(!c){const id=randomUUID();run('INSERT INTO private_conversations(id,user_low,user_high,created_at,created_by) VALUES (?,?,?,?,?)',id,low,high,Date.now(),req.user.id);c=one('SELECT * FROM private_conversations WHERE id=?',id);}run(`UPDATE private_conversations SET ${c.user_low===req.user.id?'blocked_low':'blocked_high'}=1 WHERE id=?`,c.id);});refreshUser(req.user.id);refreshUser(a.m.user_id);res.json({ok:true});});
 const brief=r=>({id:r.id,channel:r.channel,reason:r.reason,status:r.status,version:r.version,created_at:r.created_at,updated_at:r.updated_at,archived_at:r.archived_at,shared_with_tree:!!r.community_id});
 app.get('/api/reports',(req,res)=>{
  flagArchived();
  const offset=Number(req.query.offset||0),mineOffset=Number(req.query.mine_offset||0);
  if([offset,mineOffset].some(n=>!Number.isSafeInteger(n)||n<0||n>1000000))fail(400,'Choose a valid report page.');
  const archived=req.query.view==='archived',rows=reviewable(req.user.id,archived);
  const mine=all(`SELECT * FROM safety_reports WHERE reporter_id=? AND archived_at IS ${archived?'NOT NULL':'NULL'}
    ORDER BY created_at DESC,id LIMIT 101 OFFSET ?`,req.user.id,mineOffset);
  res.set('Cache-Control','private, no-store').json({...summary(req.user.id),
    mine:mine.slice(0,100).map(brief),mine_more:mine.length>100,mine_next_offset:mineOffset+100,
    queue:rows.slice(offset,offset+100).map(brief),more:rows.length>offset+100,next_offset:offset+100});
 });
 function reviewReport(req){
  const r=one('SELECT * FROM safety_reports WHERE id=?',req.params.id);
  if(!r||!canReview(req.user.id,r))fail(404,'Report not found.');
  return r;
 }
 const account=id=>one('SELECT id,name,username,deleted_at FROM users WHERE id=?',id);
 const queueRow=r=>({...brief(r),tree:one('SELECT name FROM communities WHERE id=?',r.community_id)?.name??null});
 const platformOnly=(req,res,next)=>{
  res.set('Cache-Control','private, no-store');
  if(!platform(req.user.id))fail(403,'Churp platform admin access is required.');
  next();
 };
 app.get('/api/admin/safety',platformOnly,(req,res)=>{
  flagArchived();
  const archived=req.query.view==='archived',offset=Number(req.query.offset??0);
  if(!Number.isSafeInteger(offset)||offset<0||offset>1_000_000)fail(400,'Choose a valid report page.');
  const params=[],where=[archived?'r.archived_at IS NOT NULL':'r.archived_at IS NULL'];
  if(reportStatuses.includes(req.query.status)){where.push('r.status=?');params.push(req.query.status);}
  if(reportReasons.some(reason=>reason.id===req.query.reason)){where.push('r.reason=?');params.push(req.query.reason);}
  if(typeof req.query.tree==='string'&&req.query.tree){where.push('r.community_id=?');params.push(req.query.tree);}
  const search=typeof req.query.q==='string'?req.query.q.trim().toLowerCase().slice(0,120):'';
  if(search){
   where.push(`(instr(lower(r.id),?)>0 OR instr(lower(r.reason),?)>0 OR instr(lower(coalesce(c.name,'')),?)>0 OR
    instr(lower(coalesce(sender.name,'')),?)>0 OR instr(lower(coalesce(sender.username,'')),?)>0)`);
   params.push(search,search,search,search,search);
  }
  const source=`FROM safety_reports r LEFT JOIN communities c ON c.id=r.community_id LEFT JOIN users sender ON sender.id=r.sender_id WHERE ${where.join(' AND ')}`;
  const rows=all(`SELECT r.*,c.name AS tree ${source} ORDER BY
    CASE r.status WHEN 'open' THEN 0 WHEN 'in_review' THEN 1 ELSE 2 END,r.created_at DESC,r.id LIMIT 51 OFFSET ?`,...params,offset);
  const counts=one(`SELECT COUNT(CASE WHEN status='open' THEN 1 END) AS open,
    COUNT(CASE WHEN status='in_review' THEN 1 END) AS inReview,
    MIN(CASE WHEN status='open' THEN created_at END) AS oldestOpen FROM safety_reports`);
  const resolution=one(`WITH times AS (
    SELECT max(0,closed_at-created_at) AS time FROM safety_reports WHERE status='resolved' AND closed_at IS NOT NULL
   ), middle AS (
    SELECT time FROM times ORDER BY time LIMIT 2-(SELECT count(*) FROM times)%2 OFFSET max(0,((SELECT count(*) FROM times)-1)/2)
   ) SELECT avg(time) AS time FROM middle`).time;
  const pending=all(`SELECT DISTINCT c.* FROM private_conversations c
    JOIN private_messages m ON m.conversation_id=c.id WHERE m.intro=1 AND m.deleted=0 AND m.removed_by IS NULL`)
    .filter(c=>!c.blocked_low&&!c.blocked_high&&!family.parentBlocked(c)&&!family.pairAllowed(c.user_low,c.user_high)).length;
  res.json({rows:rows.slice(0,50).map(r=>({...brief(r),tree:r.tree})),more:rows.length>50,nextOffset:offset+50,
    total:one(`SELECT COUNT(*) AS n ${source}`,...params).n,counts:{...counts,medianResolution:resolution,pendingParentReview:pending},
    trees:all(`SELECT DISTINCT c.id,c.name FROM communities c JOIN safety_reports r ON r.community_id=c.id ORDER BY c.name COLLATE NOCASE`)});
 });
 app.get('/api/reports/:id',(req,res)=>{
  flagArchived();
  const r=reviewReport(req),sender=account(r.sender_id),reporter=account(r.reporter_id);
  const prior=all('SELECT * FROM safety_reports WHERE sender_id=?',r.sender_id).filter(item=>canReview(req.user.id,item));
  const counts=Object.fromEntries(['open','in_review','resolved'].map(status=>[status,prior.filter(item=>item.status===status).length]));
  audit(r,req.user.id,'viewed');
  res.set('Cache-Control','private, no-store').json({report:{...brief(r),...unpack(r),reporter:reporter?.name,sender:sender?.name,
    reporter_account:reporter,sender_account:sender,sender_counts:counts,tree_admin_access:!!r.community_id}});
 });
 app.get('/api/reports/:id/previous',(req,res)=>{
  const r=reviewReport(req),offset=Number(req.query.offset??0);
  if(!Number.isSafeInteger(offset)||offset<0||offset>1_000_000)fail(400,'Choose a valid report page.');
  const rows=all('SELECT * FROM safety_reports WHERE sender_id=? AND id<>? ORDER BY created_at DESC,id',r.sender_id,r.id)
    .filter(item=>canReview(req.user.id,item));
  res.set('Cache-Control','private, no-store').json({rows:rows.slice(offset,offset+50).map(queueRow),total:rows.length,
    more:rows.length>offset+50,nextOffset:offset+50});
 });
 function correspondenceAccess(req){
  const r=one('SELECT * FROM safety_reports WHERE id=?',req.params.id);
  if(!r||(r.reporter_id!==req.user.id&&!canReview(req.user.id,r)))fail(404,'Report not found.');
  return r;
 }
 app.get('/api/reports/:id/correspondence',(req,res)=>{
  const r=correspondenceAccess(req),offset=Number(req.query.offset??0);
  if(!Number.isSafeInteger(offset)||offset<0||offset>1_000_000)fail(400,'Choose a valid report page.');
  const rows=all('SELECT * FROM report_correspondence WHERE report_id=? ORDER BY rowid DESC LIMIT 51 OFFSET ?',r.id,offset);
  res.set('Cache-Control','private, no-store').json({messages:rows.slice(0,50).reverse().map(row=>({id:row.id,role:row.role,
    body:vault.open('report-correspondence',row.id,row.contents),at:row.created_at})),more:rows.length>50,nextOffset:offset+50});
 });
 function sendCorrespondence(req,res){
  const r=correspondenceAccess(req),reviewer=req.body.asReviewer===true;
  if(reviewer?!canReview(req.user.id,r):r.reporter_id!==req.user.id)fail(404,'Report not found.');
  const body=req.body.body;
  if(typeof body!=='string'||!body.trim()||body.trim().length>4000)fail(400,'Write a message of 1 to 4,000 characters.');
  const id=randomUUID(),role=reviewer?'reviewer':'reporter',time=Date.now();
  transaction(()=>{
   run('INSERT INTO report_correspondence VALUES (?,?,?,?,?,?)',id,r.id,req.user.id,role,vault.seal('report-correspondence',id,body.trim()),time);
   audit(r,req.user.id,`correspondence:${role}`);
  });
  refresh();res.status(201).json({message:{id,role,body:body.trim(),at:time}});
 }
 app.patch('/api/reports/:id',async(req,res)=>{flagArchived();const r=one('SELECT * FROM safety_reports WHERE id=?',req.params.id);if(!r||!canReview(req.user.id,r))fail(404,'Report not found.');const {status,note='',action='none',expected_version}=req.body;if(!reportStatuses.includes(status)||!['none','remove_message'].includes(action)||typeof note!=='string'||note.length>2000||!Number.isSafeInteger(expected_version))fail(400,'Choose a status and a review note under 2,000 characters.');if(action==='remove_message'&&status!=='resolved')fail(400,'Resolve the report when removing a message.');
  transaction(()=>{const current=one('SELECT * FROM safety_reports WHERE id=?',r.id);if(!canReview(req.user.id,current))fail(404,'Report not found.');if(current.version!==expected_version)fail(409,'This report changed. Reopen it before saving.');if(current.archived_at&&(terminal(status)||action!=='none'))fail(400,'An archived report can be moved to Open or In review.');const contents=unpack(current);if(action==='remove_message'){
   if(current.channel==='nest'){
    const m=one('SELECT * FROM messages WHERE id=?',current.message_id);
    if(m){run("UPDATE messages SET deleted=1,body='',ciphertext=NULL WHERE id=?",m.id);run('DELETE FROM message_reactions WHERE nest_message_id=?',m.id);run('DELETE FROM message_files WHERE message_id=?',m.id);run('DELETE FROM notifications WHERE message_id=?',m.id);
     if(['document','sheet'].includes(m.message_kind)){run("UPDATE messages SET deleted=1,body='',ciphertext=NULL WHERE reply_to=? AND message_kind='document_update'",m.id);run('DELETE FROM shared_documents WHERE message_id=?',m.id);}
     const related={poll:['poll_vote','poll_votes','poll_id'],rsvp:['rsvp_response','rsvp_responses','event_id'],assignments:['assignment_op','assignment_lists','message_id']}[m.message_kind];
     if(related){run("UPDATE messages SET deleted=1,body='',ciphertext=NULL WHERE reply_to=? AND message_kind=?",m.id,related[0]);run(`DELETE FROM ${related[1]} WHERE ${related[2]}=?`,m.id);}
    }
   }else run('UPDATE private_messages SET deleted=1 WHERE id=?',current.message_id);
   audit(current,req.user.id,'removed_message');
  }contents.review_note=note;if(action!=='none'||!contents.action)contents.action=action;
   const time=now(),closedAt=terminal(status)?current.closed_at??time:null;
   run('UPDATE safety_reports SET contents=?,status=?,version=version+1,updated_at=?,closed_at=?,archived_at=NULL WHERE id=?',
    vault.seal('safety-report',r.id,JSON.stringify(contents)),status,time,closedAt,r.id);
   audit(current,req.user.id,`status:${status}`);
  });refresh();res.json({ok:true});
 });
 return {summary,isPlatform:platform,close:()=>clearTimeout(archiveTimer)};
}

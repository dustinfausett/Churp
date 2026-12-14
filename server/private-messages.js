import {treeDisplayName} from './profile-names.js';
import {validateNotificationPreviews} from './notification-previews.js';
import {previewProof} from '../shared/notification-previews.js';
import {randomUUID} from 'node:crypto';
import {rateLimit} from 'express-rate-limit';
import * as enc from '../shared/encryption.js';
export function installPrivateMessages({app,db,encryption,family,transaction,refreshUser,group,groupAdmin,testing,notifyPrivate,notifyIntro,supportUnread=()=>0}){
 const one=(s,...a)=>db.prepare(s).get(...a),all=(s,...a)=>db.prepare(s).all(...a),run=(s,...a)=>db.prepare(s).run(...a);
 const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
 transaction(()=>{
  const existing=one("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='private_conversation_names'");
  db.exec(`CREATE TABLE IF NOT EXISTS private_conversation_names(
    conversation_id TEXT NOT NULL REFERENCES private_conversations(id) ON DELETE CASCADE,
    viewer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, pending_contact INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(conversation_id,viewer_id)
  )`);
  if(!existing)run(`INSERT INTO private_conversation_names(conversation_id,viewer_id,name)
    SELECT c.id,c.user_low,u.name FROM private_conversations c JOIN users u ON u.id=c.user_high
    UNION ALL SELECT c.id,c.user_high,u.name FROM private_conversations c JOIN users u ON u.id=c.user_low WHERE c.user_low<>c.user_high`);
 });
 const limited=rateLimit({windowMs:60000,limit:testing?10000:1200,keyGenerator:req=>req.user.id,message:{error:'Please wait before sending more private messages.'}});
 const shared=(a,b)=>one('SELECT 1 FROM community_members a JOIN community_members b ON a.community_id=b.community_id WHERE a.user_id=? AND b.user_id=?',a,b);
 const conversation=(id,uid)=>one('SELECT * FROM private_conversations WHERE id=? AND (user_low=? OR user_high=?)',id,uid,uid)||fail(404,'Private conversation not found.');
 const participant=(c,uid)=>c.user_low===uid?c.user_high:c.user_low;
 function checked(req){encryption.device(req);const c=conversation(req.params.id,req.user.id);if(one('SELECT 1 FROM users WHERE id IN (?,?) AND deleted_at IS NOT NULL',c.user_low,c.user_high))fail(403,'This account has been deleted. Existing messages remain available.');if(family.parentBlocked(c))fail(403,'A linked parent has blocked this conversation.');if(!family.pairAllowed(c.user_low,c.user_high)&&!family.introAllowed(req.user.id,c)&&!one('SELECT 1 FROM private_messages WHERE conversation_id=? AND user_id=? AND client_id=? AND ciphertext=?',c.id,req.user.id,req.recurringDelivery?`${req.body?.clientId}:${req.recurringDelivery}`:req.body?.clientId||'',req.body?.ciphertext||''))fail(403,'A linked parent must review the first message before more private messages can be sent.');if(c.blocked_low||c.blocked_high)fail(403,'This conversation is blocked.');return c;}
 async function roster(c,sender){const approval_required=!family.pairAllowed(c.user_low,c.user_high),ids=approval_required?[...new Set([sender,...family.parents(c.user_low).map(p=>p.parent_id),...family.parents(c.user_high).map(p=>p.parent_id)])].sort():family.readerIds(c);for(const id of ids)await encryption.ensureManaged(id);const readers=ids.map(id=>{const i=encryption.identity(id);return {id,public_key:i.public_key,fingerprint:i.fingerprint,custody:i.custody,parent:![c.user_low,c.user_high].includes(id)};});return {approval_required,readers,roster_hash:await enc.digest(enc.canonical(readers)),self_encrypted:readers.every(r=>r.custody==='self'&&!one('SELECT 1 FROM e2ee_managed_keys WHERE user_id=?',r.id))};}
 const peopleFields='u.id,u.name,u.username,u.avatar_id,u.avatar_choice,u.avatar_style';
 const usernamePerson=(value,uid)=>{
  if(typeof value!=='string')return null;const username=value.trim().replace(/^@/,'').toLowerCase();if(!/^[a-z0-9_]{3,30}$/.test(username))return null;
  const person=one(`SELECT ${peopleFields} FROM users u WHERE u.username=? AND u.id<>?`,username,uid);
  if(!person||!family.ready(person.id)||one('SELECT 1 FROM private_conversations WHERE ((user_low=? AND user_high=?) OR (user_low=? AND user_high=?)) AND (blocked_low<>0 OR blocked_high<>0)',uid,person.id,person.id,uid))return null;
  return {...person,requires_parent_approval:!family.pairAllowed(uid,person.id)};
 };
 const searchLimited=rateLimit({windowMs:60000,limit:testing?1000:60,keyGenerator:req=>req.user.id,message:{error:'Please wait before searching more usernames.'}});
 app.get('/api/private/username',searchLimited,(req,res)=>{res.set('Cache-Control','no-store');res.json({person:usernamePerson(req.query.username,req.user.id)});});
 app.get('/api/private/people',(req,res)=>res.json({people:all(`SELECT DISTINCT ${peopleFields} FROM users u JOIN community_members b ON b.user_id=u.id JOIN community_members a ON a.community_id=b.community_id WHERE a.user_id=? AND u.id<>? UNION SELECT ${peopleFields} FROM users u JOIN personal_contacts pc ON pc.linked_user_id=u.id WHERE pc.owner_id=? AND u.id<>? ORDER BY name COLLATE NOCASE,id`,req.user.id,req.user.id,req.user.id,req.user.id).filter(p=>family.ready(p.id)).map(p=>{const c=one('SELECT * FROM private_conversations WHERE (user_low=? AND user_high=?) OR (user_low=? AND user_high=?)',p.id,req.user.id,req.user.id,p.id);return {...p,requires_parent_approval:!family.pairAllowed(req.user.id,p.id),can_introduce:!c||family.introAllowed(req.user.id,c),messaging_blocked:!!c&&(!!c.blocked_low||!!c.blocked_high||family.parentBlocked(c)),tree_ids:all('SELECT b.community_id FROM community_members b JOIN community_members a ON a.community_id=b.community_id WHERE b.user_id=? AND a.user_id=?',p.id,req.user.id).map(r=>r.community_id)}}),trees:all('SELECT c.id,c.name FROM communities c JOIN community_members cm ON cm.community_id=c.id WHERE cm.user_id=? ORDER BY c.name COLLATE NOCASE',req.user.id)}));
 app.get('/api/groups/:id/individual-recipients',(req,res)=>{const g=group(req.params.id);if(!groupAdmin(req.user.id,g))fail(403,'Only Nest admins can send individually from this Nest.');res.json({people:all(`SELECT ${peopleFields} FROM users u JOIN group_members gm ON gm.user_id=u.id JOIN community_members cm ON cm.user_id=u.id AND cm.community_id=? WHERE gm.group_id=? AND u.id<>? ORDER BY u.name COLLATE NOCASE`,g.community_id,g.id,req.user.id).filter(p=>family.pairAllowed(req.user.id,p.id))});});
 app.post('/api/private/conversations',limited,(req,res)=>{
  const viewer=req.user.id,selfChat=req.body.self===true,byUsername=Object.hasOwn(req.body,'username');
  const found=byUsername?usernamePerson(req.body.username,viewer):null;
  if(byUsername&&!found)fail(404,'No available account matches that username.');
  const peer=selfChat?viewer:byUsername?found.id:req.body.user_id;
  if(typeof peer!=='string'||peer===viewer&&!selfChat)fail(400,'Choose one other Churp member.');
  if(!family.ready(peer))fail(403,'This account has not completed its age and parent setup.');
  let source=null;
  if(req.body.source_nest!=null&&!selfChat){
    if(typeof req.body.source_nest!=='string')fail(400,'Choose a valid Nest.');
    source=group(req.body.source_nest);
    const membership=one(`SELECT 1 FROM community_members a JOIN community_members b ON a.community_id=b.community_id
      WHERE a.community_id=? AND a.user_id=? AND b.user_id=?`,source.community_id,viewer,peer);
    const viewerJoined=one('SELECT 1 FROM group_members WHERE group_id=? AND user_id=?',source.id,viewer);
    if(!membership||(!viewerJoined&&!groupAdmin(viewer,source)))fail(403,'Choose a member of a shared Tree.');
    if(!groupAdmin(viewer,source)&&!one('SELECT 1 FROM group_members WHERE group_id=? AND user_id=?',source.id,peer)){
      fail(403,'Choose a member of this Nest.');
    }
  }
  const [low,high]=[peer,viewer].sort();
  const c=transaction(()=>{
    let existing=one('SELECT * FROM private_conversations WHERE user_low=? AND user_high=?',low,high);
    if(!existing){
      if(!selfChat&&!byUsername&&!shared(viewer,peer)&&!family.guardian(viewer,peer)&&!family.guardian(peer,viewer))fail(403,'Choose a person from a shared Tree.');
      const id=randomUUID();
      run('INSERT INTO private_conversations(id,user_low,user_high,created_at,created_by) VALUES (?,?,?,?,?)',id,low,high,Date.now(),viewer);
      existing=conversation(id,viewer);
      const chosen=(person)=>source?one(`SELECT ${treeDisplayName('u','?')} AS name FROM users u WHERE id=?`,source.community_id,person).name:
        one('SELECT name FROM users WHERE id=?',person).name;
      run('INSERT INTO private_conversation_names(conversation_id,viewer_id,name) VALUES (?,?,?)',id,viewer,chosen(peer));
      if(!selfChat)run('INSERT INTO private_conversation_names(conversation_id,viewer_id,name) VALUES (?,?,?)',id,peer,chosen(viewer));
    }
    if(source&&!family.pairAllowed(viewer,peer))run('UPDATE private_conversation_names SET pending_contact=1 WHERE conversation_id=? AND viewer_id=?',existing.id,viewer);
    if((source||byUsername)&&family.pairAllowed(viewer,peer)&&!existing.blocked_low&&!existing.blocked_high&&!family.parentBlocked(existing)){
      const saved=one('SELECT name FROM private_conversation_names WHERE conversation_id=? AND viewer_id=?',existing.id,viewer);
      const name=saved?.name||found?.name||one('SELECT name FROM users WHERE id=?',peer).name;
      run(`INSERT INTO personal_contacts(id,owner_id,name,phone,linked_user_id,created_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(owner_id,linked_user_id) DO NOTHING`,randomUUID(),viewer,name,null,peer,Date.now());
    }
    return existing;
  });
  family.requests(viewer,peer);
  refreshUser(viewer);
  res.json({conversation:c,approval_required:!family.pairAllowed(viewer,peer)});
 });
 app.get('/api/private/conversations',(req,res)=>{const list=all(`SELECT c.*,pins.position AS pin_position,(SELECT token FROM private_read_markers WHERE user_id=? AND conversation_id=c.id) AS unread_token,u.id AS peer_id,CASE WHEN u.deleted_at IS NOT NULL THEN u.name ELSE COALESCE(pc.name,pn.name,u.name) END AS name,u.username,u.avatar_id,u.avatar_choice,u.avatar_style,(SELECT MAX(pm.id) FROM private_messages pm WHERE pm.conversation_id=c.id) AS latest_id,
    (SELECT pm.created_at FROM private_messages pm WHERE pm.conversation_id=c.id ORDER BY pm.id DESC LIMIT 1) AS latest_message_at,
    (SELECT COUNT(*) FROM private_messages pm WHERE pm.conversation_id=c.id AND (pm.user_id<>? OR c.user_low=c.user_high) AND pm.deleted=0 AND pm.removed_by IS NULL AND pm.id>CASE WHEN c.user_low=? THEN c.read_low ELSE c.read_high END) AS unread
    FROM private_conversations c LEFT JOIN private_conversation_pins pins ON pins.conversation_id=c.id AND pins.user_id=? JOIN users u ON u.id=CASE WHEN c.user_low=? THEN c.user_high ELSE c.user_low END
    LEFT JOIN personal_contacts pc ON pc.owner_id=? AND pc.linked_user_id=u.id
    LEFT JOIN private_conversation_names pn ON pn.conversation_id=c.id AND pn.viewer_id=?
    WHERE c.user_low=? OR c.user_high=? ORDER BY latest_id DESC,c.created_at DESC`,req.user.id,req.user.id,req.user.id,req.user.id,req.user.id,req.user.id,req.user.id,req.user.id,req.user.id);
   res.json({support_unread:supportUnread(req.user.id),conversations:list.map(c=>({...c,unread:(!family.pairAllowed(c.user_low,c.user_high)||family.parentBlocked(c)||c.blocked_low||c.blocked_high)?0:Math.max(c.unread,Number(!!c.unread_token)),marked_unread:!!c.unread_token,inactive:!!one('SELECT 1 FROM users WHERE id IN (?,?) AND deleted_at IS NOT NULL',c.user_low,c.user_high),supervised:family.supervised(c),approval_required:!family.pairAllowed(c.user_low,c.user_high),parent_blocked:family.parentBlocked(c),hidden_by_parent:family.parentBlocked(c,req.user.id),can_introduce:family.introAllowed(req.user.id,c)}))});});
 app.post('/api/private/conversations/:id/contact',limited,(req,res)=>{
   const viewer=req.user.id,c=conversation(req.params.id,viewer),peer=participant(c,viewer);
   if(peer===viewer)fail(400,'Notes to self do not have a contact.');
   const user=one('SELECT id,name FROM users WHERE id=? AND deleted_at IS NULL',peer);
   if(!user)fail(404,'This contact is no longer available.');
   const saved=()=>one(`SELECT pc.*,b.birthday FROM personal_contacts pc LEFT JOIN contact_birthdays b ON b.contact_id=pc.id
     WHERE pc.owner_id=? AND pc.linked_user_id=?`,viewer,peer);
   let contact=saved();
   if(!contact){
     if(!family.pairAllowed(viewer,peer)||family.parentBlocked(c))fail(403,'Parent approval is required before saving this contact.');
     const name=one('SELECT name FROM private_conversation_names WHERE conversation_id=? AND viewer_id=?',c.id,viewer)?.name||user.name;
     run(`INSERT INTO personal_contacts(id,owner_id,name,phone,linked_user_id,created_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(owner_id,linked_user_id) DO NOTHING`,randomUUID(),viewer,Array.from(name).slice(0,100).join(''),null,peer,Date.now());
     contact=saved();refreshUser(viewer);
   }
   res.set('Cache-Control','private, no-store').json({contact});
 });
 app.get('/api/private/conversations/:id/roster',async(req,res)=>res.json(await roster(checked(req),req.user.id)));
 app.patch('/api/private/conversations/:id/pin',limited,(req,res)=>{
   const c=conversation(req.params.id,req.user.id),{pinned,pin_position:position}=req.body;
   if(c.user_low===c.user_high)fail(400,'Notes to self already has a permanent place.');
   if(pinned!==undefined&&typeof pinned!=='boolean'||position!==undefined&&(!Number.isSafeInteger(position)||position<0)||pinned===undefined&&position===undefined)fail(400,'Choose a pin or a valid position.');
   transaction(()=>{const pins=all('SELECT conversation_id FROM private_conversation_pins WHERE user_id=? ORDER BY position,conversation_id',req.user.id).map(r=>r.conversation_id),old=pins.indexOf(c.id);
     if(position!==undefined&&old<0&&pinned!==true)fail(400,'Pin this conversation before moving it.');
     if(old>=0)pins.splice(old,1);if(pinned!==false)pins.splice(Math.min(position??(old<0?pins.length:old),pins.length),0,c.id);
     run('DELETE FROM private_conversation_pins WHERE user_id=?',req.user.id);pins.forEach((id,i)=>run('INSERT INTO private_conversation_pins VALUES (?,?,?)',req.user.id,id,i));
   });refreshUser(req.user.id);res.json({ok:true});
 });
 const ownMessage=req=>{encryption.device(req);const m=one('SELECT * FROM private_messages WHERE id=?',req.params.id)||fail(404,'Message not found.'),c=conversation(m.conversation_id,req.user.id);if(m.user_id!==req.user.id)fail(403,'You can only change your own messages.');return {m,c};};
 const editable=req=>{const a=ownMessage(req);if(a.m.deleted||a.m.removed_by)fail(409,'This message is no longer available to edit.');if(a.c.blocked_low||a.c.blocked_high||family.parentBlocked(a.c)||!family.pairAllowed(a.c.user_low,a.c.user_high))fail(403,'Editing is paused until this conversation is approved and unblocked.');return a;};
 function editRoster(c,m){const ids=family.readerIds(c).filter(id=>one('SELECT 1 FROM private_message_readers WHERE message_id=? AND user_id=?',m.id,id)),readers=ids.map(id=>{const i=encryption.identity(id);if(!i)fail(409,'Message keys changed.');return {id,public_key:i.public_key,fingerprint:i.fingerprint,custody:i.custody,parent:![c.user_low,c.user_high].includes(id)};});return {readers,self_encrypted:readers.every(r=>r.custody==='self'&&!one('SELECT 1 FROM e2ee_managed_keys WHERE user_id=?',r.id))};}
 async function describedEdit(c,m){const rs=editRoster(c,m);return {...rs,roster_hash:await enc.digest(enc.canonical(rs.readers)),edit_version:m.edit_version};}
 app.get('/api/private/messages/:id/edit-roster',async(req,res)=>{const {c,m}=editable(req);res.set('Cache-Control','no-store').json(await describedEdit(c,m));});
 app.put('/api/private/messages/:id/content',limited,async(req,res)=>{
   const {m,c}=editable(req),{expectedVersion,clientId,ciphertext,rosterHash,files,signature}=req.body;
   if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0||typeof clientId!=='string'||!/^[0-9a-f-]{36}$/i.test(clientId))fail(400,'A valid edit version and unique edit ID are required.');
   if(m.edit_version===expectedVersion+1&&m.edit_client_id===clientId&&m.ciphertext===ciphertext)return res.json({ok:true,edit_version:m.edit_version});
   if(m.edit_version!==expectedVersion)fail(409,'This message changed. Reopen the editor before saving.');
   const original=all('SELECT file_id FROM private_message_files WHERE message_id=? ORDER BY file_id',m.id).map(r=>r.file_id);
   if(!Array.isArray(files)||enc.canonical([...files].sort())!==enc.canonical(original))fail(400,'Editing text must keep the original attachments.');
   const rs=await describedEdit(c,m);if(rs.roster_hash!==rosterHash)fail(409,'Message keys changed. Reopen the editor.');
   try{await enc.validateCiphertext(ciphertext,rs.readers.map(r=>r.public_key));await enc.verify(encryption.identity(req.user.id).public_key,'private-edit',{messageId:m.id,conversationId:c.id,expectedVersion,clientId,rosterHash,cipherHash:await enc.digest(ciphertext),files},signature);}catch{fail(400,'The encrypted edit could not be verified.');}
   transaction(()=>{const fresh=editable(req).m;if(fresh.edit_version!==expectedVersion)fail(409,'This message changed while editing.');if(enc.canonical(editRoster(c,fresh))!==enc.canonical({readers:rs.readers,self_encrypted:rs.self_encrypted}))fail(409,'Message keys changed. Reopen the editor.');
     if(one('SELECT 1 FROM private_messages WHERE edit_client_id=? OR client_id=?',clientId,clientId))fail(409,'That edit ID has already been used.');
     if(family.supervised(c)){const copies=all('SELECT parent_id AS user_id,ciphertext FROM private_guardian_copies WHERE message_id=? UNION ALL SELECT user_id,ciphertext FROM private_delivery_copies WHERE message_id=?',m.id,m.id),reader_ids=all('SELECT user_id FROM private_message_readers WHERE message_id=?',m.id).map(r=>r.user_id);run('INSERT INTO private_message_versions VALUES (?,?,?)',m.id,m.edit_version,JSON.stringify({...fresh,copies,reader_ids,files:original.map(id=>({id}))}));}
     run("UPDATE private_messages SET ciphertext=?,content_client_id=NULL,recipient_hash=?,signer_fingerprint=?,self_encrypted=?,edit_version=edit_version+1,edit_client_id=?,edited_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",ciphertext,rosterHash,encryption.identity(req.user.id).fingerprint,Number(rs.self_encrypted),clientId,m.id);
     run('DELETE FROM private_guardian_copies WHERE message_id=?',m.id);run('DELETE FROM private_delivery_copies WHERE message_id=?',m.id);run('DELETE FROM private_message_readers WHERE message_id=?',m.id);rs.readers.forEach(r=>run('INSERT INTO private_message_readers VALUES (?,?)',m.id,r.id));
   });for(const id of family.readerIds(c))refreshUser(id);res.json({ok:true,edit_version:expectedVersion+1});
 });
 app.delete('/api/private/messages/:id',limited,(req,res)=>{const {m,c}=ownMessage(req);run('UPDATE private_messages SET deleted=1 WHERE id=?',m.id);for(const id of family.readerIds(c))refreshUser(id);res.json({ok:true});});
 app.get('/api/private/messages/:id/history',(req,res)=>{
   encryption.device(req);const m=one('SELECT * FROM private_messages WHERE id=?',req.params.id),c=m&&one('SELECT * FROM private_conversations WHERE id=?',m.conversation_id);if(!c||!family.viewChild(req.user.id,c,req.query.child_id))fail(404,'Message history not found.');
   const messages=all('SELECT record FROM private_message_versions WHERE message_id=? ORDER BY version',m.id).map(r=>JSON.parse(r.record)).filter(r=>r.reader_ids.includes(req.user.id)).map(r=>({...r,ciphertext:r.copies.find(copy=>copy.user_id===req.user.id)?.ciphertext||r.ciphertext,signer_key:one('SELECT public_key FROM e2ee_key_history WHERE user_id=? AND fingerprint=?',r.user_id,r.signer_fingerprint)?.public_key||encryption.identity(r.user_id)?.public_key,retained_for_parent:true}));res.set('Cache-Control','no-store').json({messages});
 });
 app.get('/api/private/conversations/:id/messages',(req,res)=>{
   encryption.device(req);const record=one('SELECT * FROM private_conversations WHERE id=?',req.params.id)||fail(404,'Private conversation not found.'),reviewing=family.viewChild(req.user.id,record,req.query.child_id);
   if(!reviewing){conversation(req.params.id,req.user.id);if(family.parentBlocked(record,req.user.id))fail(403,'A linked parent has blocked this conversation.');}
   const before=req.query.before===undefined?Number.MAX_SAFE_INTEGER:Number(req.query.before);if(!Number.isSafeInteger(before)||before<1)fail(400,'Invalid message cursor.');
   const rows=all(`SELECT pm.*,COALESCE(kh.public_key,i.public_key) AS signer_key,CASE WHEN u.deleted_at IS NOT NULL OR u.id=? THEN u.name ELSE COALESCE(pc.name,pn.name,u.name) END AS name FROM private_messages pm JOIN users u ON u.id=pm.user_id LEFT JOIN personal_contacts pc ON pc.owner_id=? AND pc.linked_user_id=u.id LEFT JOIN private_conversation_names pn ON pn.conversation_id=pm.conversation_id AND pn.viewer_id=? LEFT JOIN e2ee_identities i ON i.user_id=pm.user_id LEFT JOIN e2ee_key_history kh ON kh.user_id=pm.user_id AND kh.fingerprint=pm.signer_fingerprint WHERE pm.conversation_id=? AND pm.id<? ORDER BY pm.id DESC LIMIT 100`,req.user.id,req.user.id,req.user.id,record.id,before);rows.reverse();
   res.set('Cache-Control','no-store');res.json({unread_token:reviewing?null:one('SELECT token FROM private_read_markers WHERE user_id=? AND conversation_id=?',req.user.id,record.id)?.token||null,messages:rows.filter(m=>reviewing?one('SELECT 1 FROM private_message_readers WHERE message_id=? AND user_id=?',m.id,req.user.id):family.participantCanRead(req.user.id,record,m)).map(m=>{
    if((m.removed_by||m.deleted)&&!reviewing)return {...m,ciphertext:null,removed:!!m.removed_by,files:[]};
    const copy=one('SELECT ciphertext FROM private_delivery_copies WHERE message_id=? AND user_id=?',m.id,req.user.id),guardian=reviewing&&one('SELECT ciphertext FROM private_guardian_copies WHERE message_id=? AND parent_id=?',m.id,req.user.id);
    return {...m,retained_for_parent:!!reviewing,ciphertext:copy?.ciphertext||guardian?.ciphertext||m.ciphertext,files:all('SELECT file_id AS id FROM private_message_files WHERE message_id=?',m.id)};
   }),more:rows.length===100,next_before:rows[0]?.id});
 });
 async function send(req,{validateOnly=false}={}){
   const c=checked(req),{clientId,ciphertext,rosterHash,signature,files=[]}=req.body,sourceNest=req.body.sourceNest??null;
   const sourceAllowed=()=>{if(sourceNest!==null&&(typeof sourceNest!=='string'||!groupAdmin(req.user.id,group(sourceNest))))fail(403,'Only Nest admins can send individually from this Nest.');};sourceAllowed();
   if(typeof clientId!=='string'||!/^[0-9a-f-]{36}$/i.test(clientId))fail(400,'A unique private message ID is required.');
   const deliveryId=req.recurringDelivery?`${clientId}:${req.recurringDelivery}`:clientId;
   const prior=one('SELECT * FROM private_messages WHERE user_id=? AND client_id=?',req.user.id,deliveryId);
   if(prior){if(prior.conversation_id!==c.id||prior.ciphertext!==ciphertext)fail(409,'This send ID has already been used.');if(validateOnly)fail(409,'This message has already been sent.');return {id:prior.id,status:prior.intro&&!family.pairAllowed(c.user_low,c.user_high)?'pending_approval':'stored'};}
   const rs=await roster(c,req.user.id);if(rs.roster_hash!==rosterHash)fail(409,'Message keys changed. Refresh and try again.');
   if(!Array.isArray(files)||files.length>5||new Set(files).size!==files.length)fail(400,'Choose up to five attachments.');
   for(const id of files)if(typeof id!=='string'||!one('SELECT 1 FROM files WHERE id=? AND user_id=? AND encrypted=1',id,req.user.id)||one('SELECT 1 FROM message_files WHERE file_id=?',id))fail(400,'Choose your encrypted private attachments.');
   try{await validateNotificationPreviews(req.body.notificationPreviews,rs.readers,req.user.id);}catch(e){fail(400,e.message);}
   const payload={conversationId:c.id,clientId,rosterHash,cipherHash:await enc.digest(ciphertext),files,sourceNest,...await previewProof(req.body.notificationPreviews)};
   try{await enc.validateCiphertext(ciphertext,rs.readers.map(r=>r.public_key));await enc.verify(encryption.identity(req.user.id).public_key,'private-send',payload,signature);}catch{fail(400,'The encrypted private message could not be verified.');}
   const latest=await roster(checked(req),req.user.id);if(latest.roster_hash!==rosterHash)fail(409,'Message keys changed. Try again.');
   if(validateOnly)return {ok:true};
   let id;transaction(()=>{checked(req);sourceAllowed();if(enc.canonical(rs.approval_required?[...new Set([req.user.id,...family.parents(c.user_low).map(p=>p.parent_id),...family.parents(c.user_high).map(p=>p.parent_id)])].sort():family.readerIds(c))!==enc.canonical(rs.readers.map(r=>r.id).sort()))fail(409,'Message keys changed. Try again.');if(rs.readers.some(r=>{const i=encryption.identity(r.id);return i.fingerprint!==r.fingerprint||i.custody!==r.custody;}))fail(409,'Message keys changed. Try again.');const repeated=one('SELECT * FROM private_messages WHERE user_id=? AND client_id=?',req.user.id,deliveryId);if(repeated){if(repeated.conversation_id!==c.id||repeated.ciphertext!==ciphertext)fail(409,'This send ID has already been used.');id=repeated.id;return;}
     id=Number(run('INSERT INTO private_messages(conversation_id,user_id,client_id,recipient_hash,ciphertext,signer_fingerprint,self_encrypted) VALUES (?,?,?,?,?,?,?)',c.id,req.user.id,deliveryId,rosterHash,ciphertext,encryption.identity(req.user.id).fingerprint,Number(rs.self_encrypted)).lastInsertRowid);run('UPDATE private_messages SET intro=?,content_client_id=? WHERE id=?',Number(rs.approval_required),req.recurringDelivery?clientId:null,id);for(const r of rs.readers)run('INSERT INTO private_message_readers VALUES (?,?)',id,r.id);files.forEach(fid=>run('INSERT INTO private_message_files VALUES (?,?)',id,fid));req.scheduledStored?.({id,status:rs.approval_required?'pending_approval':'stored',channel:'private'});});
   for(const r of rs.readers)refreshUser(r.id);if(rs.approval_required)notifyIntro?.(c,id);else notifyPrivate?.(participant(c,req.user.id),c.id,{id,sender:req.user,clientId,notificationPreviews:req.body.notificationPreviews});return {id,status:rs.approval_required?'pending_approval':'stored'};
 }
 app.post('/api/private/conversations/:id/messages',limited,async(req,res)=>res.status(201).json(await send(req)));

 app.post('/api/private/conversations/:id/unread',limited,(req,res)=>{const c=conversation(req.params.id,req.user.id);run('INSERT INTO private_read_markers VALUES (?,?,?) ON CONFLICT(user_id,conversation_id) DO UPDATE SET token=excluded.token',req.user.id,c.id,randomUUID());refreshUser(req.user.id);res.json({ok:true});});
 app.post('/api/private/conversations/:id/read',(req,res)=>{const c=conversation(req.params.id,req.user.id),{through,unread_token:token}=req.body;if(!Number.isSafeInteger(through)||through<0)fail(400,'Choose the last displayed message.');if(token!==undefined&&token!==null&&(typeof token!=='string'||token.length>100))fail(400,'Invalid unread marker.');const max=one('SELECT COALESCE(MAX(id),0) AS n FROM private_messages WHERE conversation_id=?',c.id).n;
   transaction(()=>{run(`UPDATE private_conversations SET ${c.user_low===req.user.id?'read_low':'read_high'}=MAX(${c.user_low===req.user.id?'read_low':'read_high'},?) WHERE id=?`,Math.min(through,max),c.id);if(Object.hasOwn(req.body,'unread_token'))run('DELETE FROM private_read_markers WHERE user_id=? AND conversation_id=? AND token=?',req.user.id,c.id,token);else run('DELETE FROM private_read_markers WHERE user_id=? AND conversation_id=?',req.user.id,c.id);});refreshUser(req.user.id);res.json({ok:true});});
 app.patch('/api/private/conversations/:id/block',(req,res)=>{const c=conversation(req.params.id,req.user.id);if(typeof req.body.blocked!=='boolean')fail(400,'Choose whether to block this conversation.');run(`UPDATE private_conversations SET ${c.user_low===req.user.id?'blocked_low':'blocked_high'}=? WHERE id=?`,Number(req.body.blocked),c.id);refreshUser(c.user_low);refreshUser(c.user_high);res.json({ok:true});});
 function saveApprovedContacts(c){
  if(!family.pairAllowed(c.user_low,c.user_high)||family.parentBlocked(c)||c.blocked_low||c.blocked_high)return;
  const updated=transaction(()=>{
   const rows=all('SELECT viewer_id,name FROM private_conversation_names WHERE conversation_id=? AND pending_contact=1',c.id);
   for(const {viewer_id,name} of rows){
    const peer=participant(c,viewer_id);
    run(`INSERT INTO personal_contacts(id,owner_id,name,phone,linked_user_id,created_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(owner_id,linked_user_id) DO NOTHING`,randomUUID(),viewer_id,name,null,peer,Date.now());
   }
   if(rows.length)run('UPDATE private_conversation_names SET pending_contact=0 WHERE conversation_id=?',c.id);
   return rows;
  });
  for(const row of updated)refreshUser(row.viewer_id);
 }
 return {send,saveApprovedContacts,canReadFile:(uid,id)=>all(`SELECT c.*,pm.id AS message_id,pm.user_id,pm.intro,pm.removed_by,pm.deleted FROM private_message_files pf JOIN private_messages pm ON pm.id=pf.message_id JOIN private_conversations c ON c.id=pm.conversation_id WHERE pf.file_id=?`,id).some(c=>{
   if([c.user_low,c.user_high].includes(uid)&&!c.removed_by&&!c.deleted&&family.participantCanRead(uid,c,{intro:c.intro,user_id:c.user_id}))return true;
   return !!one('SELECT 1 FROM private_message_readers WHERE message_id=? AND user_id=?',c.message_id,uid)&&(family.viewChild(uid,c,c.user_low)||family.viewChild(uid,c,c.user_high));
 })};
}

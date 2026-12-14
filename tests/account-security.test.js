import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { installSupport } from '../server/support.js';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { installAdminOverview } from '../server/admin-overview.js';
import { hash, passwordMatches } from '../server/security.js';

async function fixture(t,email=true,options={}){
 const dir=mkdtempSync(join(tmpdir(),'churp-account-security-')),mail=[];
 const runtime=createApp({dataDir:dir,testing:true,googleClientId:'',pushEnabled:false,appUrl:'https://app.churptree.com',mailer:email?async value=>{mail.push(value);}:null,...options});
 const server=createServer(runtime.app);await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}/api`;
 t.after(async()=>{runtime.close();await new Promise(r=>server.close(r));rmSync(dir,{recursive:true,force:true});});
 async function req(path,cookie,method='GET',body,headers={}){const form=body instanceof FormData,r=await fetch(base+path,{method,headers:{...(cookie?{cookie}:{}),...(body&&!form?{'Content-Type':'application/json'}:{}),...headers},body:body?form?body:JSON.stringify(body):undefined});return {status:r.status,data:r.headers.get('content-type')?.includes('json')?await r.json():new Uint8Array(await r.arrayBuffer()),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function ok(...args){const r=await req(...args);assert.ok(r.status<300,JSON.stringify(r));return r;}
 async function register(username,extra={}){return ok('/auth/register',null,'POST',{birth_date:'1990-01-01',username,name:username,password:'Initial account password!',...extra});}
 const link=kind=>new URL(mail.filter(m=>m.subject.includes(kind==='reset'?'Reset':'Verify')).at(-1).text.match(/https:\/\/\S+/)[0]);
 return {runtime,req,ok,register,mail,link};
}
test('password changes require the current password, rotate sessions and keep encryption identities',async t=>{
 const f=await fixture(t),a=await f.register('password_owner'),other=await f.ok('/auth/login',null,'POST',{username:'password_owner',password:'Initial account password!'});
 const device=(await f.ok('/e2ee/managed-device',a.cookie,'POST',{deviceId:'b3e721f6-a10e-4c2e-af32-ed544d5a3d02',deviceName:'Fixture'})).data;
 assert.equal((await f.req('/me/password',a.cookie,'POST',{currentPassword:'wrong',password:'New account password!'})).status,403);
 assert.equal((await f.req('/me/password',a.cookie,'POST',{currentPassword:'Initial account password!',password:'short'})).status,400);
 const changed=await f.ok('/me/password',a.cookie,'POST',{currentPassword:'Initial account password!',password:'New account password!'});
 assert.notEqual(changed.cookie,a.cookie);assert.equal((await f.req('/me',a.cookie)).status,401);assert.equal((await f.req('/me',other.cookie)).status,401);assert.equal((await f.req('/me',changed.cookie)).status,200);
 assert.equal((await f.req('/auth/login',null,'POST',{username:'password_owner',password:'Initial account password!'})).status,401);
 assert.equal((await f.ok('/e2ee/account',changed.cookie)).data.identity.fingerprint,device.identity.fingerprint);
 assert.equal(f.runtime.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=?').get(a.data.user.id).n,1);
 f.runtime.db.prepare("UPDATE users SET password=NULL,google_id='google-test' WHERE id=?").run(a.data.user.id);
 assert.equal((await f.req('/me/password',changed.cookie,'POST',{currentPassword:'New account password!',password:'Other account password!'})).status,400);
});
test('verified recovery email, single-use expiring links and password resets do not disclose account existence',async t=>{
 const f=await fixture(t),a=await f.register('recovery_owner'),b=await f.register('recovery_other');
 assert.equal((await f.req('/me/recovery-email',a.cookie,'POST',{email:'owner@example.com',currentPassword:'wrong'})).status,403);
 await f.ok('/me/recovery-email',a.cookie,'POST',{email:'Owner@Example.com',currentPassword:'Initial account password!'});
 assert.equal((await f.ok('/me',a.cookie)).data.user.recovery_email,null);
 await f.ok('/auth/forgot-password',null,'POST',{account:'recovery_owner'});assert.equal(f.mail.length,1);
 let verify=f.link('verify'),verificationToken=verify.searchParams.get('verify_email');assert.equal(verify.origin,'https://app.churptree.com');
 assert.ok(f.runtime.db.prepare('SELECT * FROM account_tokens WHERE token_hash=?').get(hash(verificationToken)));
 assert.ok(!JSON.stringify(f.runtime.db.prepare('SELECT * FROM account_tokens').all()).includes(verificationToken));
 await f.ok('/auth/verify-email',null,'POST',{token:verificationToken});assert.equal((await f.req('/auth/verify-email',null,'POST',{token:verificationToken})).status,400);
 const user=(await f.ok('/me',a.cookie)).data.user;assert.equal(user.recovery_email,'owner@example.com');assert.equal(user.recovery_email_verified,true);
 await f.ok('/me/recovery-email',b.cookie,'POST',{email:'different@example.com',currentPassword:'Initial account password!'});
 const oldVerify=f.link('verify').searchParams.get('verify_email');await f.ok('/me/recovery-email',b.cookie,'POST',{email:'new@example.com',currentPassword:'Initial account password!'});assert.equal((await f.req('/auth/verify-email',null,'POST',{token:oldVerify})).status,400);
 const before=f.mail.length,known=await f.ok('/auth/forgot-password',null,'POST',{account:'owner@example.com'}),unknown=await f.ok('/auth/forgot-password',null,'POST',{account:'nobody@example.com'});assert.deepEqual(known.data,unknown.data);assert.equal(f.mail.length,before+1);
 const resetToken=f.link('reset').searchParams.get('reset_password');assert.equal((await f.req('/auth/reset-password',null,'POST',{token:resetToken,password:'short'})).status,400);
 await f.ok('/auth/reset-password',null,'POST',{token:resetToken,password:'Reset account password!'});
 assert.equal((await f.req('/auth/reset-password',null,'POST',{token:resetToken,password:'Another account password!'})).status,400);assert.equal((await f.req('/me',a.cookie)).status,401);
 const login=await f.ok('/auth/login',null,'POST',{username:'recovery_owner',password:'Reset account password!'});
 await f.ok('/auth/forgot-password',null,'POST',{account:'recovery_owner'});const expired=f.link('reset').searchParams.get('reset_password');f.runtime.db.prepare('UPDATE account_tokens SET expires_at=0 WHERE token_hash=?').run(hash(expired));assert.equal((await f.req('/auth/reset-password',null,'POST',{token:expired,password:'Another account password!'})).status,400);
 await f.ok('/me/recovery-email',login.cookie,'DELETE',{currentPassword:'Reset account password!'});assert.equal((await f.ok('/me',login.cookie)).data.user.recovery_email,null);
 assert.equal((await f.req('/auth/forgot-password',null,'POST',{account:'recovery_owner'},{origin:'https://evil.example'})).status,403);
 assert.deepEqual(f.runtime.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('email recovery stays unavailable without delivery configuration while password changes remain available',async t=>{
 const f=await fixture(t,false),a=await f.register('no_email');assert.equal((await f.ok('/config')).data.recoveryEmailEnabled,false);
 assert.equal((await f.req('/auth/forgot-password',null,'POST',{account:'no_email'})).status,503);
 await f.ok('/me/password',a.cookie,'POST',{currentPassword:'Initial account password!',password:'Changed without an email!'});
});

test('admin-entered recovery email is visible while awaiting verification',async t=>{
 const f=await fixture(t),operator=await f.register('recovery_operator'),member=await f.register('recovery_member');
 f.runtime.db.prepare('INSERT INTO report_reviewers VALUES (?)').run(operator.data.user.id);
 const path=`/admin/users/${member.data.user.id}/recovery-email`;
 const saved=await f.ok(path,operator.cookie,'PATCH',{email:'Member@example.com'});
 assert.equal(saved.data.email,'member@example.com');
 assert.equal(saved.data.verificationSent,true);
 const users=await f.ok('/admin/users?email=member%40example.com',operator.cookie);
 assert.equal(users.data.rows[0].email,'member@example.com');
 assert.equal(users.data.rows[0].recovery,'Unverified');
 assert.equal(users.data.rows[0].emailPending,1);
 const token=f.link('verify').searchParams.get('verify_email');
 await f.ok('/auth/verify-email',null,'POST',{token});
 assert.equal((await f.ok('/admin/users?email=member%40example.com',operator.cookie)).data.rows[0].emailPending,0);
});

test('an admin can save a pending recovery address while email delivery is unavailable',async t=>{
 const f=await fixture(t,false),operator=await f.register('offline_mail_operator'),member=await f.register('offline_mail_member');
 f.runtime.db.prepare('INSERT INTO report_reviewers VALUES (?)').run(operator.data.user.id);
 const saved=await f.ok(`/admin/users/${member.data.user.id}/recovery-email`,operator.cookie,'PATCH',{email:'pending@example.com'});
 assert.equal(saved.data.verificationSent,false);
 const users=await f.ok('/admin/users?email=pending%40example.com',operator.cookie);
 assert.equal(users.data.rows[0].email,'pending@example.com');
 assert.equal(users.data.rows[0].recovery,'Unverified');
});

test('temporary passwords grant only a one-time password change before sign-in',async t=>{
 const f=await fixture(t,false);
 const admin=await f.register('temporary_operator'),member=await f.register('temporary_member');
 f.runtime.db.prepare('INSERT INTO report_reviewers VALUES (?)').run(admin.data.user.id);
 const id=member.data.user.id,path=`/admin/users/${id}/temporary-password`;
 assert.equal((await f.req(path,member.cookie,'POST',{})).status,403);
 const issued=(await f.ok(path,admin.cookie,'POST',{})).data;
 assert.ok(issued.expiresAt>Date.now());
 const stored=f.runtime.db.prepare('SELECT * FROM temporary_passwords WHERE user_id=?').get(id);
 assert.equal(await passwordMatches(issued.temporaryPassword,stored.secret_hash),true);
 const login={username:'temporary_member',password:issued.temporaryPassword,temporaryPasswordFlow:true};
 assert.equal((await f.req('/auth/login',null,'POST',{...login,temporaryPasswordFlow:false})).status,401);
 const claimed=await f.ok('/auth/login',null,'POST',login);
 assert.ok(claimed.data.temporaryPasswordToken);
 assert.equal(claimed.cookie,undefined);
 assert.equal(claimed.data.user,undefined);
 assert.equal((await f.req('/auth/login',null,'POST',login)).status,401);
 const token=claimed.data.temporaryPasswordToken,password='New account password!';
 assert.equal((await f.req('/auth/temporary-password',null,'POST',{token,password:issued.temporaryPassword})).status,400);
 const changed=await f.ok('/auth/temporary-password',null,'POST',{token,password});
 assert.equal(changed.data.user.id,id);
 assert.equal((await f.req('/me',member.cookie)).status,401);
 assert.equal((await f.req('/auth/temporary-password',null,'POST',{token,password})).status,400);
 assert.equal((await f.req('/auth/login',null,'POST',{username:login.username,password:'Initial account password!'})).status,401);
 assert.equal((await f.ok('/auth/login',null,'POST',{username:login.username,password})).data.user.id,id);
});

test('a custom temporary password replaces the previous credential and cannot be reused as the permanent password',async t=>{
 const f=await fixture(t,false),admin=await f.register('custom_temp_admin'),member=await f.register('custom_temp_member');
 f.runtime.db.prepare('INSERT INTO report_reviewers VALUES (?)').run(admin.data.user.id);
 const id=member.data.user.id,path=`/admin/users/${id}/temporary-password`;
 // A Google-only user can use this recovery path to set their first Churp password.
 f.runtime.db.prepare('UPDATE users SET password=NULL,google_id=? WHERE id=?').run('google-fixture',id);
 const first=(await f.ok(path,admin.cookie,'POST',{})).data.temporaryPassword;
 const password='Support-selected password 42!';
 assert.equal((await f.ok(path,admin.cookie,'POST',{password})).data.temporaryPassword,password);
 const login={username:'custom_temp_member',temporaryPasswordFlow:true};
 assert.equal((await f.req('/auth/login',null,'POST',{...login,password:first})).status,401);
 const {temporaryPasswordToken:token}=(await f.ok('/auth/login',null,'POST',{...login,password})).data;
 assert.equal((await f.req('/auth/temporary-password',null,'POST',{token,password})).status,400);
 assert.equal((await f.ok('/auth/temporary-password',null,'POST',{token,password:'Different permanent password!'})).data.user.id,id);
});

test('admin rights control access and the last active admin cannot be removed',async t=>{
 const f=await fixture(t,false),admin=await f.register('rights_admin'),member=await f.register('rights_member');
 const adminId=admin.data.user.id,memberId=member.data.user.id;
 f.runtime.db.prepare('INSERT INTO report_reviewers VALUES (?)').run(adminId);
 const path=id=>`/admin/users/${id}/admin-rights`;
 assert.equal((await f.req('/admin/access',member.cookie)).status,403);
 assert.equal((await f.req(path(memberId),member.cookie,'PATCH',{enabled:true})).status,403);
 assert.equal((await f.req(path(adminId),admin.cookie,'PATCH',{enabled:false})).status,409);
 await f.ok(path(memberId),admin.cookie,'PATCH',{enabled:true});
 await f.ok('/admin/access',member.cookie);
 await f.ok('/admin/users',member.cookie);
 await f.ok(path(memberId),admin.cookie,'PATCH',{enabled:false});
 assert.equal((await f.req('/admin/access',member.cookie)).status,403);
 assert.equal((await f.req('/admin/users',member.cookie)).status,403);
});

test('yearly Overview recovers historical activity and reports undated Trees separately',async t=>{
 const f=await fixture(t,false),a=await f.register('history_operator'),b=await f.register('history_member');
 const db=f.runtime.db,users=[a.data.user.id,b.data.user.id],age=30*86400000;
 const tracked=Date.parse('2025-10-01T12:00:00Z'),earlier=Date.parse('2025-05-01T12:00:00Z');
 db.prepare('UPDATE admin_metrics_config SET started_at=?').run(tracked);
 for(const user of users)db.prepare('INSERT INTO sessions VALUES (?,?,?)').run('historic-'+user,user,earlier+age);
 db.prepare('INSERT INTO admin_activity VALUES (?,?,?)').run(users[0],'2025-10-01',tracked);
 db.prepare("INSERT INTO communities(id,name,owner_id) VALUES ('undated','Undated Tree',?)").run(users[0]);
 db.prepare("INSERT INTO admin_tree_creations VALUES ('dated',?)").run(tracked);
 let handler;
 installAdminOverview({db,sessionAge:age,isPlatformAdmin:()=>true,app:{locals:{},
   post(){},patch(){},get(path,fn){if(path==='/api/admin/overview')handler=fn;}}});
 const clock=t.mock.method(Date,'now',()=>Date.parse('2025-12-01T12:00:00Z'));
 try{
   let result;
   handler({user:{id:users[0]},query:{period:'year'}},{json(value){result=value;}});
   assert.deepEqual(result.cards.active,{current:2,previous:null,partial:true});
   assert.deepEqual(result.cards.trees,{current:1,previous:null,partial:true,undated:1});
 }finally{clock.mock.restore();}
});

test('admin Tree stats and support share one authorized ticket with its owner',async t=>{
 const f=await fixture(t),operator=await f.register('trees_support_operator',{name:undefined,first_name:'Dustin',last_name:'Support',display_name:'Support Operator'}),owner=await f.register('trees_support_owner'),other=await f.register('trees_support_other');
 const db=f.runtime.db,ownerId=owner.data.user.id;
 for(const actor of [operator,other])db.prepare('INSERT INTO report_reviewers VALUES (?)').run(actor.data.user.id);
 db.prepare("INSERT INTO communities(id,name,owner_id) VALUES ('support-tree','Support Tree',?)").run(ownerId);
 db.prepare("INSERT INTO community_members VALUES ('support-tree',?,'owner')").run(ownerId);
 db.prepare("INSERT INTO groups(id,community_id,name) VALUES ('support-nest','support-tree','Announcements')").run();
 db.prepare("INSERT INTO messages(group_id,user_id,body) VALUES ('support-nest',?,'Existing message')").run(ownerId);
 assert.equal((await f.req('/admin/trees',owner.cookie)).status,403);
 const stats=await f.ok('/admin/trees?period=year&name=Support',operator.cookie);
 assert.equal(stats.data.total,1);
 assert.equal(stats.data.rows[0].participation,100);
 assert.equal(stats.data.rows[0].messages,1);
 assert.equal((await f.ok('/admin/trees/support-tree/statistics?period=day',operator.cookie)).data.series.at(-1).activeNests,1);
 const path='/admin/trees/support-tree/support';
 assert.equal((await f.req(path,owner.cookie,'POST',{ownerId,body:'Denied'})).status,403);
 await f.ok(path,operator.cookie,'POST',{ownerId,body:'Can we help?'});
 assert.equal((await f.ok('/support/conversation',owner.cookie)).data.unread,1);
 const history=(await f.ok('/support/messages',owner.cookie)).data;
 assert.equal(history.messages[0].body,'Can we help?');
 assert.equal((await f.ok('/support/messages',other.cookie)).data.messages.length,0);
 assert.equal((await f.ok('/support/conversation',owner.cookie,'POST',{})).data.ticket,history.ticket);
 await f.ok('/support/read',owner.cookie,'POST',{through:history.messages[0].id});
 assert.equal((await f.ok('/support/conversation',owner.cookie)).data.unread,0);
 await f.ok('/support/messages',owner.cookie,'POST',{body:'Yes, please.'});
 const shared=(await f.ok(`/admin/users/${ownerId}/support`,other.cookie)).data;
 assert.equal(shared.ticket,history.ticket);
 assert.equal(shared.messages.at(-1).body,'Yes, please.');
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM support_tickets').get().n,1);
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM support_ticket_messages WHERE contents LIKE '%Yes, please.%'").get().n,0);
 assert.equal((await f.req('/admin/trees/support-tree/members',owner.cookie)).status,403);
 const members=(await f.ok('/admin/trees/support-tree/members',operator.cookie)).data.members;
 assert.deepEqual(members,[{id:ownerId,name:'trees_support_owner',username:'trees_support_owner',role:'owner'}]);
 assert.equal((await f.ok(`/admin/users?id=${ownerId}`,operator.cookie)).data.total,1);
 assert.equal((await f.req('/admin/trees/support-tree/archive',owner.cookie,'POST',{})).status,403);
 await f.ok('/admin/trees/support-tree/archive',operator.cookie,'POST',{});
 assert.equal((await f.ok('/admin/trees',operator.cookie)).data.total,0);
 assert.equal((await f.ok('/admin/trees?view=archived',operator.cookie)).data.rows[0].id,'support-tree');
 assert.equal((await f.ok('/communities',owner.cookie)).data.communities.length,0);
 assert.equal((await f.req('/groups/support-nest/messages',owner.cookie)).status,404);
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE group_id='support-nest'").get().n,1);
});

test('Tree display names and private contact aliases stay scoped and protect minor surnames',async t=>{
 const f=await fixture(t,false);
 const a=await f.register('name_plan_adult',{name:undefined,first_name:'Avery',last_name:'Lane',display_name:''});
 const b=await f.register('name_plan_peer',{name:undefined,first_name:'Morgan',last_name:'River',display_name:''});
 const child=await f.register('name_plan_child',{name:undefined,first_name:'Jamie',last_name:'PrivateSurname',display_name:'',birth_date:'2013-06-01'});
 assert.equal(a.data.user.name,'Avery Lane');
 assert.equal(child.data.user.name,'Jamie');
 const db=f.runtime.db,aid=a.data.user.id,bid=b.data.user.id,cid=child.data.user.id;
 for(const [tree,nest] of [['test-tree-a','test-nest-a'],['test-tree-b','test-nest-b']]){
   db.prepare('INSERT INTO communities(id,name,owner_id) VALUES (?,?,?)').run(tree,tree,aid);
   db.prepare("INSERT INTO community_members VALUES (?,?,'owner'),(?,?,'member'),(?,?,'member')").run(tree,aid,tree,bid,tree,cid);
   db.prepare('INSERT INTO groups(id,community_id,name) VALUES (?,?,?)').run(nest,tree,nest);
   db.prepare('INSERT INTO group_members(group_id,user_id) VALUES (?,?),(?,?)').run(nest,aid,nest,bid);
 }
 await f.ok('/me',b.cookie,'PATCH',{tree_display_names:{'test-tree-a':'Coach Morgan','test-tree-b':'Moe'}});
 const roster=(await f.ok('/communities/test-tree-a/members',a.cookie)).data.members;
 assert.equal(roster.find(user=>user.id===bid).name,'Coach Morgan');
 assert.equal(roster.find(user=>user.id===cid).name,'Jamie');
 assert.equal('last_name' in roster.find(user=>user.id===cid),false);
 assert.equal((await f.ok('/communities/test-tree-b/members',a.cookie)).data.members.find(user=>user.id===bid).name,'Moe');
 const opened=await f.ok('/private/conversations',a.cookie,'POST',{user_id:bid,source_nest:'test-nest-a'});
 assert.equal((await f.ok('/private/conversations',a.cookie)).data.conversations[0].name,'Coach Morgan');
 const other=await f.ok('/private/conversations',a.cookie,'POST',{user_id:bid,source_nest:'test-nest-b'});
 assert.equal(other.data.conversation.id,opened.data.conversation.id);
 const {contacts}= (await f.ok('/contacts',a.cookie)).data;
 assert.equal(contacts[0].name,'Coach Morgan');
 await f.ok(`/contacts/${contacts[0].id}`,a.cookie,'PATCH',{name:'My saved name',linked_user_id:bid,phone:''});
 assert.equal((await f.ok('/private/conversations',a.cookie)).data.conversations[0].name,'My saved name');
 assert.equal((await f.ok('/private/conversations',b.cookie)).data.conversations[0].name,'Avery Lane');
});

test('Edit Contact opens the viewer’s contact and birthdays are entered privately',async t=>{
 const f=await fixture(t,false),a=await f.register('birthday_contact_owner'),b=await f.register('birthday_contact_peer'),c=await f.register('birthday_contact_other');
 const aid=a.data.user.id,bid=b.data.user.id,db=f.runtime.db;
 db.prepare("INSERT INTO communities(id,name,owner_id) VALUES ('contact-tree','Contact Tree',?)").run(aid);
 db.prepare("INSERT INTO community_members VALUES ('contact-tree',?,'owner'),('contact-tree',?,'member')").run(aid,bid);
 const opened=(await f.ok('/private/conversations',a.cookie,'POST',{user_id:bid})).data.conversation;
 const path=`/private/conversations/${opened.id}/contact`;
 assert.equal((await f.req(path,c.cookie,'POST',{})).status,404);
 const initial=(await f.ok(path,a.cookie,'POST',{})).data.contact;
 assert.equal(initial.linked_user_id,bid);
 assert.equal(initial.birthday,null);
 assert.equal((await f.ok(path,a.cookie,'POST',{})).data.contact.id,initial.id);
 const edit=`/contacts/${initial.id}`;
 assert.equal((await f.req(edit,a.cookie,'PATCH',{name:'Invalid',birthday:'2023-02-29'})).status,400);
 assert.equal((await f.ok('/contacts',a.cookie)).data.contacts[0].name,initial.name);
 const saved=(await f.ok(edit,a.cookie,'PATCH',{name:'My contact',birthday:'2000-02-29'})).data.contact;
 assert.equal(saved.birthday,'2000-02-29');
 assert.equal((await f.ok('/private/conversations',a.cookie)).data.conversations[0].name,'My contact');
 assert.equal((await f.ok('/contacts',b.cookie)).data.contacts.length,0);
 assert.equal((await f.req(edit,b.cookie,'PATCH',{birthday:'2001-02-01'})).status,404);
 assert.equal((await f.ok(edit,a.cookie,'PATCH',{name:'Updated contact'})).data.contact.birthday,'2000-02-29');
 assert.equal((await f.ok(edit,a.cookie,'PATCH',{birthday:null})).data.contact.birthday,null);
});

test('legacy accounts can complete missing names and preserve their display name',async t=>{
 const f=await fixture(t,false),legacy=await f.register('legacy_name_prompt');
 assert.equal(legacy.data.user.first_name,null);
 assert.equal(legacy.data.user.last_name,null);
 assert.equal((await f.req('/me/account-name',legacy.cookie,'PATCH',{first_name:'Legacy',last_name:' '})).status,400);
 const update=(await f.ok('/me/account-name',legacy.cookie,'PATCH',{first_name:'Legacy',last_name:'Person'})).data.user;
 assert.equal(update.first_name,'Legacy');
 assert.equal(update.last_name,'Person');
 assert.equal(update.name,'legacy_name_prompt');
 assert.equal((await f.req('/me',legacy.cookie,'PATCH',{last_name:''})).status,400);
 const loggedIn=(await f.ok('/auth/login',null,'POST',{username:'legacy_name_prompt',password:'Initial account password!'})).data.user;
 assert.equal(loggedIn.first_name,'Legacy');
 assert.equal(loggedIn.last_name,'Person');
});

test('numbered support tickets keep conversations separate and follow customer reply status transitions',async t=>{
 const f=await fixture(t,false),member=await f.register('ticket_queue_member'),other=await f.register('ticket_queue_other'),admin=await f.register('ticket_queue_admin');
 const db=f.runtime.db,uid=member.data.user.id,aid=admin.data.user.id;
 db.prepare('INSERT INTO report_reviewers VALUES (?)').run(aid);
 db.prepare("INSERT INTO communities(id,name,owner_id) VALUES ('ticket-tree','Ticket customer Tree',?)").run(uid);
 db.prepare("INSERT INTO community_members VALUES ('ticket-tree',?,'owner')").run(uid);
 assert.equal((await f.req('/support/tickets',other.cookie,'POST',{subject:'Invalid scope',body:'Private',treeId:'ticket-tree'})).status,400);
 const create=(subject,body,treeId)=>f.ok('/support/tickets',member.cookie,'POST',{subject,body,treeId});
 const first=(await create('Login trouble','Issue one','ticket-tree')).data.ticket;
 const second=(await create('Calendar issue','Issue two')).data.ticket;
 assert.notEqual(first.id,second.id);
 assert.equal(second.number,first.number+1);
 assert.equal(first.status,'needs_reply');
 assert.equal((await f.ok('/support/tickets',member.cookie)).data.tickets.length,2);
 const read=id=>`/support/tickets/${id}/messages`;
 assert.equal((await f.req(read(first.id),other.cookie)).status,404);
 assert.equal((await f.ok(read(second.id),member.cookie)).data.messages[0].body,'Issue two');
 assert.equal((await f.req('/admin/tickets',member.cookie)).status,403);
 assert.equal((await f.ok('/admin/tickets?status=needs_reply&q=login',admin.cookie)).data.total,1);
 const path=`/admin/tickets/${first.id}`;
 const {details}= (await f.ok(path,admin.cookie)).data;
 await f.ok(path,admin.cookie,'PATCH',{status:'closed',subject:details.subject,category:'Account access',assignedTo:aid,version:details.version});
 assert.equal((await f.ok(path,admin.cookie)).data.details.status,'needs_reply');
 await f.ok(path+'/notes',admin.cookie,'POST',{body:'Confidential internal note'});
 await f.ok(path+'/replies',admin.cookie,'POST',{body:'Can you send a screenshot?'});
 assert.equal((await f.ok(path,admin.cookie)).data.details.status,'waiting_on_user');
 assert.equal((await f.ok('/support/tickets',member.cookie)).data.tickets.find(ticket=>ticket.id===first.id).unread,1);
 await f.ok(read(first.id),member.cookie,'POST',{body:'I sent the screenshot.'});
 const waiting=(await f.ok(path,admin.cookie)).data.details;
 assert.equal(waiting.status,'needs_reply');
 const liveTicket=(await f.ok('/support/tickets',member.cookie)).data.tickets.find(ticket=>ticket.id===first.id);
 assert.ok(liveTicket.lastMessageAt>=liveTicket.createdAt);
 assert.equal((await f.req(path+'/close',admin.cookie,'POST',{version:waiting.version-1})).status,409);
 await f.ok(path+'/close',admin.cookie,'POST',{version:waiting.version});
 assert.equal((await f.ok('/admin/tickets?view=archived',admin.cookie)).data.rows[0].id,first.id);
 const closedTicket=(await f.ok('/support/tickets',member.cookie)).data.tickets.find(ticket=>ticket.id===first.id);
 assert.equal(closedTicket.lastMessageAt,liveTicket.lastMessageAt);
 assert.equal((await f.ok('/admin/tickets',admin.cookie)).data.total,1);
 assert.equal((await f.req(path+'/replies',admin.cookie,'POST',{body:'Closed ticket'})).status,409);
 await f.ok(read(first.id),member.cookie,'POST',{body:'This issue is back.'});
 const reprised=(await f.ok(path,admin.cookie)).data;
 assert.equal(reprised.details.status,'needs_reply');
 assert.equal((await f.ok('/admin/tickets?view=archived',admin.cookie)).data.total,0);
 assert.equal(reprised.details.assigned_to,aid);
 assert.equal(reprised.notes[0].body,'Confidential internal note');
 const userView=(await f.ok(read(first.id),member.cookie)).data;
 assert.equal(userView.ticketInfo.number,first.number);
 assert.equal(userView.messages.length,4);
 assert.equal('notes' in userView,false);
});

test('the multi-ticket migration preserves old ticket IDs and message foreign keys',t=>{
 const dir=mkdtempSync(join(tmpdir(),'churp-ticket-migration-')),db=new DatabaseSync(':memory:');
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
 db.exec(`
   PRAGMA foreign_keys=ON;
   CREATE TABLE users(id TEXT PRIMARY KEY);
   INSERT INTO users VALUES ('member');
   CREATE TABLE support_tickets(
     id TEXT PRIMARY KEY,user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
     tree_id TEXT,status TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,user_read_through INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE support_ticket_messages(
     id INTEGER PRIMARY KEY,message_id TEXT NOT NULL UNIQUE,ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
     sender TEXT NOT NULL,agent_id TEXT,contents TEXT NOT NULL,created_at INTEGER NOT NULL
   );
   INSERT INTO support_tickets VALUES ('legacy-id','member',NULL,'open',1,2,0);
 `);
 installSupport({app:{get(){},post(){},patch(){}},db,dataDir:dir,transaction(fn){
   db.exec('BEGIN');
   try{const result=fn();db.exec('COMMIT');return result;}
   catch(error){db.exec('ROLLBACK');throw error;}
 }});
 assert.equal(db.prepare("SELECT number FROM support_tickets WHERE id='legacy-id'").get().number,1);
 db.exec(`INSERT INTO support_tickets(id,user_id,subject,created_at,updated_at) VALUES ('second-id','member','New issue',3,3);
   INSERT INTO support_ticket_messages(id,message_id,ticket_id,sender,agent_id,contents,created_at) VALUES (1,'original-message','legacy-id','user',NULL,'fixture',1);`);
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM support_tickets WHERE user_id='member'").get().n,2);
 assert.equal(db.prepare("PRAGMA foreign_key_check('support_ticket_messages')").all().length,0);
});

test('support screenshots are readable by the customer and authorized admins only',async t=>{
 const f=await fixture(t,false),member=await f.register('support_image_member'),outsider=await f.register('support_image_other'),admin=await f.register('support_image_admin');
 f.runtime.db.prepare('INSERT INTO report_reviewers VALUES (?)').run(admin.data.user.id);
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR6cAAAAASUVORK5CYII=','base64');
 const intake=new FormData();
 intake.set('subject','Screenshot issue');
 intake.set('image',new Blob([png],{type:'image/png'}),'screenshot.png');
 const ticket=(await f.ok('/support/tickets',member.cookie,'POST',intake)).data.ticket;
 const thread=`/support/tickets/${ticket.id}/messages`;
 const history=(await f.ok(thread,member.cookie)).data.messages;
 assert.equal(history[0].body,'');
 const id=history[0].imageId;
 assert.deepEqual(Buffer.from((await f.ok(`/support/images/${id}`,member.cookie)).data),png);
 assert.deepEqual(Buffer.from((await f.ok(`/admin/support/images/${id}`,admin.cookie)).data),png);
 assert.equal((await f.req(`/support/images/${id}`,outsider.cookie)).status,404);
 assert.equal((await f.req(`/admin/support/images/${id}`,outsider.cookie)).status,403);
 const invalid=new FormData();
 invalid.set('image',new Blob(['<svg/>'],{type:'image/png'}),'fake.png');
 assert.equal((await f.req(thread,member.cookie,'POST',invalid)).status,400);
 const reply=(await f.ok(`/admin/tickets/${ticket.id}/replies`,admin.cookie,'POST',{body:'Thanks for the screenshot.'})).data.message;
 assert.equal(reply.body,'Thanks for the screenshot.');
 const adminImage=new FormData();
 adminImage.set('image',new Blob([png],{type:'image/png'}),'instructions.png');
 const pictured=(await f.ok(`/admin/tickets/${ticket.id}/replies`,admin.cookie,'POST',adminImage)).data.message;
 assert.equal(pictured.sender,'support');
 assert.deepEqual(Buffer.from((await f.ok(`/support/images/${pictured.imageId}`,member.cookie)).data),png);
 assert.equal((await f.req(`/support/images/${pictured.imageId}`,outsider.cookie)).status,404);
});

test('signup requires an email and keeps it pending when delivery is unavailable',async t=>{
 const f=await fixture(t,false,{requireSignupEmail:true});
 const password='Initial account password!',base={username:'email_required_signup',first_name:'First',last_name:'Last',birth_date:'1990-01-01',password};
 assert.equal((await f.req('/auth/register',null,'POST',base)).status,400);
 assert.equal((await f.req('/auth/register',null,'POST',{...base,email:'invalid'})).status,400);
 const {data,cookie}=await f.ok('/auth/register',null,'POST',{...base,email:'PERSON@example.com'});
 assert.equal(data.user.account_email_present,true);
 assert.equal(data.user.pending_recovery_email,'person@example.com');
 assert.equal(data.user.recovery_email_verified,false);
 assert.equal((await f.ok('/me',cookie)).data.user.account_email_present,true);
});

test('existing users can submit missing names and email together without replacing an existing address',async t=>{
 const f=await fixture(t),legacy=await f.register('setup_email_legacy');
 assert.equal(legacy.data.user.account_email_present,false);
 const names={first_name:'New',last_name:'Names'};
 assert.equal((await f.req('/me/account-setup',legacy.cookie,'PATCH',names)).status,400);
 const updated=(await f.ok('/me/account-setup',legacy.cookie,'PATCH',{...names,email:'legacy@example.com'})).data.user;
 assert.equal(updated.pending_recovery_email,'legacy@example.com');
 assert.equal(updated.name,'setup_email_legacy');
 const verify=f.link('verify').searchParams.get('verify_email');
 await f.ok('/auth/verify-email',null,'POST',{token:verify});
 const second=(await f.ok('/me/account-setup',legacy.cookie,'PATCH',{email:'other@example.com'})).data.user;
 assert.equal(second.recovery_email,'legacy@example.com');
 assert.equal(second.pending_recovery_email,null);
 const google=await f.register('setup_email_google',{first_name:'Google',last_name:'Member'});
 f.runtime.db.prepare('UPDATE users SET google_email=? WHERE id=?').run('google@example.com',google.data.user.id);
 assert.equal((await f.ok('/me',google.cookie)).data.user.account_email_present,true);
});

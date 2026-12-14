import {randomUUID} from 'node:crypto';
import {rateLimit} from 'express-rate-limit';
import {keyVault} from './key-vault.js';

export function installSupport({app,db,dataDir,isPlatformAdmin,family,refreshUser,transaction,testing,notifySupport}){
  db.exec(`
    CREATE TABLE IF NOT EXISTS support_tickets(
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      tree_id TEXT, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, user_read_through INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS support_ticket_messages(
      id INTEGER PRIMARY KEY, message_id TEXT NOT NULL UNIQUE,
      ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
      sender TEXT NOT NULL CHECK(sender IN ('user','support')), agent_id TEXT,
      contents TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS support_thread_history ON support_ticket_messages(ticket_id,id);
  `);
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const vault=keyVault(dataDir,!!one('SELECT 1 FROM support_ticket_messages LIMIT 1'));
  const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
  const limit=rateLimit({windowMs:15*60_000,limit:testing?1000:30,keyGenerator:req=>req.user.id});
  const ownTicket=id=>one('SELECT * FROM support_tickets WHERE user_id=?',id);
  const owner=treeId=>one(`SELECT u.id FROM communities c JOIN users u ON u.id=c.owner_id
    WHERE c.id=? AND u.deleted_at IS NULL`,treeId);
  const platform=(req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    if(!isPlatformAdmin(req.user.id))return res.status(403).json({error:'Churp platform admin access is required.'});
    next();
  };
  function openTicket(userId,treeId){
    const now=Date.now();
    run(`INSERT INTO support_tickets(id,user_id,tree_id,created_at,updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(user_id) DO NOTHING`,randomUUID(),userId,treeId,now,now);
    return ownTicket(userId);
  }
  function history(ticket,before){
    if(!ticket)return {ticket:null,messages:[],more:false};
    const cursor=/^\d{1,15}$/.test(before??'')?Number(before):Number.MAX_SAFE_INTEGER;
    const rows=db.prepare(`SELECT * FROM support_ticket_messages WHERE ticket_id=? AND id<? ORDER BY id DESC LIMIT 51`).all(ticket.id,cursor);
    return {ticket:ticket.id,more:rows.length>50,messages:rows.slice(0,50).reverse().map(m=>({
      id:m.id,sender:m.sender,body:vault.open('support-message',m.message_id,m.contents),at:m.created_at,
    }))};
  }
  function append(ticket,sender,actor,body){
    const messageId=randomUUID(),now=Date.now();
    const result=run(`INSERT INTO support_ticket_messages(message_id,ticket_id,sender,agent_id,contents,created_at)
      VALUES (?,?,?,?,?,?)`,messageId,ticket.id,sender,sender==='support'?actor.id:null,
      vault.seal('support-message',messageId,body),now);
    run("UPDATE support_tickets SET status='open',updated_at=? WHERE id=?",now,ticket.id);
    return {id:Number(result.lastInsertRowid),sender,body,at:now};
  }
  function body(value){
    if(typeof value!=='string'||!value.trim()||value.trim().length>4000)fail(400,'Write a message of 1 to 4,000 characters.');
    return value.trim();
  }
  function unreadCount(userId){
    const ticket=ownTicket(userId);
    return ticket?one(`SELECT COUNT(*) AS count FROM support_ticket_messages
      WHERE ticket_id=? AND sender='support' AND id>?`,ticket.id,ticket.user_read_through).count:0;
  }
  app.get('/api/support/conversation',(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const ticket=ownTicket(req.user.id);
    res.json({exists:!!ticket,unread:unreadCount(req.user.id)});
  });
  app.post('/api/support/conversation',limit,(req,res)=>{
    const ticket=openTicket(req.user.id,null);
    res.json({ticket:ticket.id});
  });
  app.get('/api/support/messages',(req,res)=>{
    res.set('Cache-Control','private, no-store');
    res.json(history(ownTicket(req.user.id),req.query.before));
  });
  app.post('/api/support/read',(req,res)=>{
    if(!Number.isSafeInteger(req.body.through)||req.body.through<0)fail(400,'Choose a valid message.');
    const ticket=ownTicket(req.user.id);
    if(ticket&&req.body.through>ticket.user_read_through&&run(`UPDATE support_tickets SET user_read_through=MAX(user_read_through,?)
      WHERE id=? AND EXISTS(SELECT 1 FROM support_ticket_messages WHERE ticket_id=? AND id=?)`,
      req.body.through,ticket.id,ticket.id,req.body.through).changes)refreshUser(req.user.id);
    res.json({ok:true});
  });
  app.post('/api/support/messages',limit,(req,res)=>{
    const message=body(req.body.body);
    const result=transaction(()=>append(openTicket(req.user.id,null),'user',req.user,message));
    refreshUser(req.user.id);
    res.status(201).json({message:result});
  });
  const account=id=>one('SELECT id FROM users WHERE id=? AND deleted_at IS NULL',id);
  function adminHistory(req,res,user){
    if(!user)fail(404,'This account is no longer available.');
    res.json({ownerId:user.id,...history(ownTicket(user.id),req.query.before)});
  }
  app.get('/api/admin/trees/:id/support',platform,(req,res)=>adminHistory(req,res,owner(req.params.id)));
  app.get('/api/admin/users/:id/support',platform,(req,res)=>adminHistory(req,res,account(req.params.id)));
  function adminSend(req,res,user,treeId){
    if(!user)fail(404,'This account is no longer available.');
    if(req.body.ownerId!==user.id)fail(409,'The Tree owner changed. Open this conversation again.');
    const text=body(req.body.body);
    if(family.youth(user.id)&&!ownTicket(user.id))fail(403,'A protected user must contact Churp Support before an admin can message them.');
    const firstName=req.user.first_name||req.user.name.trim().split(/\s+/)[0]||'';
    const signature=[firstName,'Churp Support'].filter(Boolean).join('\n');
    const result=transaction(()=>append(openTicket(user.id,treeId),'support',req.user,`${text}\n\n${signature}`));
    refreshUser(user.id);
    notifySupport(user.id);
    res.status(201).json({message:result});
  }
  app.post('/api/admin/trees/:id/support',platform,limit,(req,res)=>adminSend(req,res,owner(req.params.id),req.params.id));
  app.post('/api/admin/users/:id/support',platform,limit,(req,res)=>adminSend(req,res,account(req.params.id),null));
  return {unreadCount};
}

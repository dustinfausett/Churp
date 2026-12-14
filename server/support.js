import {randomUUID} from 'node:crypto';
import {rateLimit} from 'express-rate-limit';
import multer from 'multer';
import {keyVault} from './key-vault.js';

const activeStatuses=['needs_reply','waiting_on_user'];
const categories=['General','Account access','Safety','Technical issue','Billing','Other'];
const schema=name=>`CREATE TABLE ${name}(
  number INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tree_id TEXT, subject TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'General',
  status TEXT NOT NULL DEFAULT 'needs_reply', assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, user_read_through INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0
)`;

function migrateTickets(db){
  const columns=db.prepare("PRAGMA table_info(support_tickets)").all();
  if(!columns.length){db.exec(schema('support_tickets'));return;}
  if(columns.some(column=>column.name==='number'))return;
  db.exec('PRAGMA foreign_keys=OFF');
  try{
    db.exec('BEGIN IMMEDIATE');
    db.exec(schema('support_tickets_next'));
    db.exec(`INSERT INTO support_tickets_next(id,user_id,tree_id,subject,status,created_at,updated_at,user_read_through)
      SELECT t.id,t.user_id,t.tree_id,'Support conversation',
        CASE WHEN (SELECT m.sender FROM support_ticket_messages m WHERE m.ticket_id=t.id ORDER BY m.id DESC LIMIT 1)='user'
          THEN 'needs_reply' ELSE t.status END,t.created_at,t.updated_at,t.user_read_through
      FROM support_tickets t ORDER BY t.created_at,t.id;
      DROP TABLE support_tickets;
      ALTER TABLE support_tickets_next RENAME TO support_tickets;`);
    if(db.prepare("PRAGMA foreign_key_check('support_ticket_messages')").get())throw new Error('Invalid support ticket migration.');
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  finally{db.exec('PRAGMA foreign_keys=ON');}
}

export function installSupport({app,db,dataDir,isPlatformAdmin,family,refreshUser,transaction,testing,notifySupport}){
  migrateTickets(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS support_ticket_config(key TEXT PRIMARY KEY);
    CREATE INDEX IF NOT EXISTS support_ticket_user ON support_tickets(user_id,updated_at);
    CREATE TABLE IF NOT EXISTS support_ticket_messages(
      id INTEGER PRIMARY KEY, message_id TEXT NOT NULL UNIQUE,
      ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
      sender TEXT NOT NULL CHECK(sender IN ('user','support')), agent_id TEXT,
      contents TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS support_thread_history ON support_ticket_messages(ticket_id,id);

    CREATE TABLE IF NOT EXISTS support_ticket_images(
      message_id INTEGER PRIMARY KEY REFERENCES support_ticket_messages(id) ON DELETE CASCADE,
      mime TEXT NOT NULL, contents TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS support_ticket_notes(
      id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL, contents TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS support_ticket_events(
      id INTEGER PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
      actor_id TEXT, action TEXT NOT NULL, created_at INTEGER NOT NULL
    );
  `);
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  const all=(sql,...args)=>db.prepare(sql).all(...args);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
  if(!one("SELECT 1 FROM pragma_table_info('support_ticket_messages') WHERE name='legacy_signature'")){
    transaction(()=>{
      db.exec('ALTER TABLE support_ticket_messages ADD COLUMN legacy_signature INTEGER NOT NULL DEFAULT 0');
      run("UPDATE support_ticket_messages SET legacy_signature=1 WHERE sender='support'");
    });
  }
  transaction(()=>{
    if(run("INSERT OR IGNORE INTO support_ticket_config VALUES ('automatic_status_v1')").changes){
      run(`UPDATE support_tickets AS t SET status=CASE WHEN (
        SELECT m.sender FROM support_ticket_messages m WHERE m.ticket_id=t.id ORDER BY m.id DESC LIMIT 1
      )='support' THEN 'waiting_on_user' ELSE 'needs_reply' END,version=version+1 WHERE status<>'closed'`);
    }
  });
  const vault=keyVault(dataDir,!!one('SELECT 1 FROM support_ticket_messages LIMIT 1')||!!one('SELECT 1 FROM support_ticket_notes LIMIT 1'));
  const limit=rateLimit({windowMs:15*60_000,limit:testing?1000:30,keyGenerator:req=>req.user.id});
  const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:1,fields:3,fieldSize:16000}}).single('image');
  const parseImage=(req,res,next)=>upload(req,res,error=>{
    if(!error)return next();
    res.status(400).json({error:error.code==='LIMIT_FILE_SIZE'?'Choose an image up to 5 MB.':'Choose one image to upload.'});
  });
  function image(req){
    const buffer=req.file?.buffer;
    if(!buffer)return null;
    const ascii=(start,end)=>buffer.toString('ascii',start,end);
    const png=buffer.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
    const jpg=buffer.subarray(0,3).equals(Buffer.from('ffd8ff','hex'));
    const gif=['GIF87a','GIF89a'].includes(ascii(0,6));
    const webp=ascii(0,4)==='RIFF'&&ascii(8,12)==='WEBP';
    const mime=png?'image/png':jpg?'image/jpeg':gif?'image/gif':webp?'image/webp':null;
    if(!mime)fail(400,'Choose a PNG, JPEG, WebP, or GIF image.');
    return {buffer,mime};
  }
  const privateResponse=res=>res.set('Cache-Control','private, no-store');
  const platform=(req,res,next)=>{
    privateResponse(res);
    if(!isPlatformAdmin(req.user.id))return res.status(403).json({error:'Churp platform admin access is required.'});
    next();
  };
  const account=id=>one('SELECT id FROM users WHERE id=? AND deleted_at IS NULL',id);
  const owner=id=>one(`SELECT u.id FROM communities c JOIN users u ON u.id=c.owner_id WHERE c.id=? AND u.deleted_at IS NULL`,id);
  const ticket=id=>one('SELECT * FROM support_tickets WHERE id=?',id)||fail(404,'Ticket not found.');
  const own=(uid,id)=>one('SELECT * FROM support_tickets WHERE id=? AND user_id=?',id,uid)||fail(404,'Ticket not found.');
  const latest=(uid,tree)=>tree===undefined
    ?one('SELECT * FROM support_tickets WHERE user_id=? ORDER BY updated_at DESC,number DESC LIMIT 1',uid)
    :one('SELECT * FROM support_tickets WHERE user_id=? AND tree_id=? ORDER BY updated_at DESC,number DESC LIMIT 1',uid,tree);
  const event=(id,actor,action)=>run('INSERT INTO support_ticket_events(ticket_id,actor_id,action,created_at) VALUES (?,?,?,?)',id,actor,action,Date.now());
  const text=(value,label,max)=>{
    if(typeof value!=='string'||!value.trim()||value.trim().length>max)fail(400,`Enter a ${label} of 1 to ${max} characters.`);
    return value.trim();
  };
  const userView=t=>({id:t.id,number:t.number,subject:t.subject,status:t.status,updatedAt:t.updated_at});
  function openTicket(uid,treeId,subject='Support conversation',actor=uid){
    const id=randomUUID(),now=Date.now();
    run("INSERT INTO support_tickets(id,user_id,tree_id,subject,created_at,updated_at,status) VALUES (?,?,?,?,?,?,'needs_reply')",id,uid,treeId,subject,now,now);
    event(id,actor,'Ticket opened');
    return ticket(id);
  }
  function history(t,before){
    if(!t)return {ticket:null,messages:[],more:false};
    const cursor=/^\d{1,15}$/.test(before??'')?Number(before):Number.MAX_SAFE_INTEGER;
    const rows=all(`SELECT m.*,i.message_id AS image_id FROM support_ticket_messages m
      LEFT JOIN support_ticket_images i ON i.message_id=m.id
      WHERE m.ticket_id=? AND m.id<? ORDER BY m.id DESC LIMIT 51`,t.id,cursor);
    return {ticket:t.id,ticketInfo:userView(t),more:rows.length>50,messages:rows.slice(0,50).reverse().map(m=>{
      const plaintext=vault.open('support-message',m.message_id,m.contents);
      const body=m.image_id&&plaintext===' '?'':plaintext;
      return {id:m.id,sender:m.sender,body:m.legacy_signature?body.replace(/\n\n[^\n]+\nChurp Support$/,''):body,at:m.created_at,imageId:m.image_id??null};
    })};
  }
  function append(t,sender,actor,value,attachment=null){
    const messageId=randomUUID(),now=Date.now();
    const result=run(`INSERT INTO support_ticket_messages(message_id,ticket_id,sender,agent_id,contents,created_at)
      VALUES (?,?,?,?,?,?)`,messageId,t.id,sender,sender==='support'?actor.id:null,vault.seal('support-message',messageId,value||' '),now);
    const id=Number(result.lastInsertRowid);
    if(attachment)run('INSERT INTO support_ticket_images VALUES (?,?,?)',id,attachment.mime,
      vault.seal('support-image',messageId,attachment.buffer.toString('base64')));
    const next=sender==='user'?'needs_reply':'waiting_on_user';
    run('UPDATE support_tickets SET status=?,updated_at=?,version=version+1 WHERE id=?',next,now,t.id);
    event(t.id,actor.id,sender==='support'?'Support replied':'User replied');
    if(next!==t.status)event(t.id,actor.id,`Status changed to ${next.replaceAll('_',' ')}`);
    return {id,sender,body:value,at:now,imageId:attachment?id:null};
  }
  const unreadSQL=`SELECT COUNT(*) AS count FROM support_ticket_messages m JOIN support_tickets t ON t.id=m.ticket_id
    WHERE t.user_id=? AND m.sender='support' AND m.id>t.user_read_through`;
  const unreadCount=uid=>one(unreadSQL,uid).count;
  app.get('/api/support/tickets',(req,res)=>{
    privateResponse(res);
    res.json({tickets:all(`SELECT t.*,(SELECT m.created_at FROM support_ticket_messages m WHERE m.ticket_id=t.id ORDER BY m.id DESC LIMIT 1) AS last_message_at,
      (SELECT COUNT(*) FROM support_ticket_messages m
      WHERE m.ticket_id=t.id AND m.sender='support' AND m.id>t.user_read_through) AS unread
      FROM support_tickets t WHERE t.user_id=? ORDER BY t.updated_at DESC,t.number DESC`,req.user.id)
      .map(t=>({...userView(t),lastMessageAt:t.last_message_at,createdAt:t.created_at,unread:t.unread})),
      trees:all(`SELECT c.id,c.name FROM communities c JOIN community_members m ON m.community_id=c.id
        WHERE m.user_id=? AND c.archived_at IS NULL ORDER BY c.name COLLATE NOCASE`,req.user.id)});
  });
  app.post('/api/support/tickets',limit,parseImage,(req,res)=>{
    const attachment=image(req),subject=text(req.body.subject,'subject',120),message=messageBody(req,attachment),treeId=req.body.treeId??null;
    if(treeId!==null&&(!treeId||typeof treeId!=='string'||!one(`SELECT 1 FROM community_members m JOIN communities c ON c.id=m.community_id
        WHERE m.user_id=? AND c.id=? AND c.archived_at IS NULL`,req.user.id,treeId)))fail(400,'Choose one of your Trees.');
    const created=transaction(()=>{
      const t=openTicket(req.user.id,treeId,subject);
      append(t,'user',req.user,message,attachment);
      return ticket(t.id);
    });
    refreshUser(req.user.id);
    res.status(201).json({ticket:userView(created)});
  });
  function markRead(t,through){
    if(!Number.isSafeInteger(through)||through<0)fail(400,'Choose a valid message.');
    if(t&&through>t.user_read_through&&run(`UPDATE support_tickets SET user_read_through=MAX(user_read_through,?)
      WHERE id=? AND EXISTS(SELECT 1 FROM support_ticket_messages WHERE ticket_id=? AND id=?)`,
      through,t.id,t.id,through).changes)refreshUser(t.user_id);
  }
  function messageBody(req,attachment){
    const value=req.body.body;
    return attachment&&(value===undefined||typeof value==='string'&&!value.trim())?'':text(value,'message',4000);
  }
  function userReply(req,res,t){
    const attachment=image(req),message=messageBody(req,attachment);
    const result=transaction(()=>append(t??openTicket(req.user.id,null),'user',req.user,message,attachment));
    refreshUser(req.user.id);
    res.status(201).json({message:result});
  }
  app.get('/api/support/tickets/:id/messages',(req,res)=>{privateResponse(res);res.json(history(own(req.user.id,req.params.id),req.query.before));});
  app.post('/api/support/tickets/:id/messages',limit,parseImage,(req,res)=>userReply(req,res,own(req.user.id,req.params.id)));
  app.post('/api/support/tickets/:id/read',(req,res)=>{markRead(own(req.user.id,req.params.id),req.body.through);res.json({ok:true});});

  // Older app builds still use a single support conversation.
  app.get('/api/support/conversation',(req,res)=>{privateResponse(res);res.json({exists:!!latest(req.user.id),unread:unreadCount(req.user.id)});});
  app.post('/api/support/conversation',limit,(req,res)=>res.json({ticket:(latest(req.user.id)||openTicket(req.user.id,null)).id}));
  app.get('/api/support/messages',(req,res)=>{privateResponse(res);res.json(history(latest(req.user.id),req.query.before));});
  app.post('/api/support/read',(req,res)=>{markRead(latest(req.user.id),req.body.through);res.json({ok:true});});
  app.post('/api/support/messages',limit,parseImage,(req,res)=>userReply(req,res,latest(req.user.id)));

  function adminHistory(req,res,user,tree){
    if(!user)fail(404,'This account is no longer available.');
    res.json({ownerId:user.id,...history(latest(user.id,tree),req.query.before)});
  }
  app.get('/api/admin/trees/:id/support',platform,(req,res)=>adminHistory(req,res,owner(req.params.id),req.params.id));
  app.get('/api/admin/users/:id/support',platform,(req,res)=>adminHistory(req,res,account(req.params.id)));
  function reply(t,actor,value,attachment){return append(t,'support',actor,value,attachment);}
  function deliver(t){
    refreshUser(t.user_id);
    notifySupport(t.user_id,t.id);
  }
  function adminSend(req,res,user,treeId){
    if(!user)fail(404,'This account is no longer available.');
    if(req.body.ownerId!==user.id)fail(409,'The recipient changed. Open this conversation again.');
    if(family.youth(user.id)&&!latest(user.id))fail(403,'A protected user must contact Churp Support before an admin can message them.');
    const value=text(req.body.body,'message',4000);
    const result=transaction(()=>{
      const prior=latest(user.id,treeId??undefined);
      const t=prior&&prior.status!=='closed'?prior:openTicket(user.id,treeId,'Support conversation',req.user.id);
      return {ticketId:t.id,message:reply(t,req.user,value)};
    });
    deliver(ticket(result.ticketId));res.status(201).json(result);
  }
  app.post('/api/admin/trees/:id/support',platform,limit,(req,res)=>adminSend(req,res,owner(req.params.id),req.params.id));
  app.post('/api/admin/users/:id/support',platform,limit,(req,res)=>adminSend(req,res,account(req.params.id),null));

  const names=`COALESCE(NULLIF(trim(coalesce(u.first_name,'')||' '||coalesce(u.last_name,'')),''),u.name)`;
  const directory=`SELECT t.*,u.username,${names} AS userName,c.name AS treeName,a.name AS assignee
    FROM support_tickets t JOIN users u ON u.id=t.user_id LEFT JOIN communities c ON c.id=t.tree_id
    LEFT JOIN users a ON a.id=t.assigned_to`;
  app.get('/api/admin/tickets',platform,(req,res)=>{
    const archived=req.query.view==='archived';
    const clauses=[archived?"t.status='closed'":"t.status<>'closed'"],params=[];
    if(!archived&&activeStatuses.includes(req.query.status)){clauses.push('t.status=?');params.push(req.query.status);}
    if(req.query.assignee==='unassigned')clauses.push('t.assigned_to IS NULL');
    if(req.query.assignee==='mine'){clauses.push('t.assigned_to=?');params.push(req.user.id);}
    const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,120):'';
    if(q){
      clauses.push(`(instr(lower(t.subject),lower(?))>0 OR instr(lower(${names}),lower(?))>0 OR
        instr(lower(u.username),lower(?))>0 OR instr(lower(coalesce(c.name,'')),lower(?))>0 OR CAST(t.number AS TEXT)=?)`);
      params.push(q,q,q,q,q.replace(/^#/, ''));
    }
    const where=clauses.length?'WHERE '+clauses.join(' AND '):'';
    const total=one(`SELECT COUNT(*) AS count FROM (${directory} ${where})`,...params).count,size=25;
    const wanted=/^\d{1,8}$/.test(req.query.page??'')?Number(req.query.page):1;
    const page=Math.min(Math.max(1,wanted),Math.max(1,Math.ceil(total/size)));
    const orders={number:'t.number',subject:'t.subject COLLATE NOCASE',userName:'userName COLLATE NOCASE',treeName:'treeName COLLATE NOCASE',
      status:'t.status',assignee:'assignee COLLATE NOCASE',updated_at:'t.updated_at',created_at:'t.created_at'};
    const order=typeof req.query.sort==='string'&&Object.hasOwn(orders,req.query.sort)?orders[req.query.sort]:orders.updated_at;
    const direction=req.query.direction==='asc'?'ASC':'DESC';
    res.json({total,page,size,rows:all(`${directory} ${where} ORDER BY ${order} ${direction},t.number DESC LIMIT ? OFFSET ?`,...params,size,(page-1)*size)});
  });
  app.get('/api/admin/tickets/:id',platform,(req,res)=>{
    const t=one(`${directory} WHERE t.id=?`,req.params.id)||fail(404,'Ticket not found.');
    const agents=all(`SELECT u.id,u.name FROM users u JOIN report_reviewers r ON r.user_id=u.id WHERE u.deleted_at IS NULL ORDER BY u.name COLLATE NOCASE`);
    const notes=all(`SELECT n.*,u.name AS agent FROM support_ticket_notes n LEFT JOIN users u ON u.id=n.agent_id
      WHERE n.ticket_id=? ORDER BY n.created_at DESC,n.id DESC LIMIT 100`,t.id).map(n=>({id:n.id,agent:n.agent,at:n.created_at,
        body:vault.open('support-note',n.id,n.contents)}));
    const events=all(`SELECT e.id,e.action,e.created_at AS at,u.name AS actor FROM support_ticket_events e
      LEFT JOIN users u ON u.id=e.actor_id WHERE e.ticket_id=? ORDER BY e.id DESC LIMIT 50`,t.id);
    res.json({...history(t,req.query.before),details:t,agents,notes,events,categories});
  });
  app.patch('/api/admin/tickets/:id',platform,(req,res)=>{
    const {category,assignedTo,version}=req.body,subject=text(req.body.subject,'subject',120);
    if(!categories.includes(category)||!Number.isSafeInteger(version))fail(400,'Choose a valid ticket category.');
    if(assignedTo!==null&&(typeof assignedTo!=='string'||!isPlatformAdmin(assignedTo)))fail(400,'Choose an active platform admin.');
    const t=transaction(()=>{
      const current=ticket(req.params.id);
      if(current.version!==version)fail(409,'This ticket has changed. Refresh it before saving.');
      run(`UPDATE support_tickets SET subject=?,category=?,assigned_to=?,updated_at=?,version=version+1 WHERE id=?`,
        subject,category,assignedTo,Date.now(),current.id);
      if(current.assigned_to!==assignedTo)event(current.id,req.user.id,assignedTo?`Assigned to ${one('SELECT name FROM users WHERE id=?',assignedTo).name}`:'Assignment cleared');
      if(current.subject!==subject)event(current.id,req.user.id,'Subject updated');
      if(current.category!==category)event(current.id,req.user.id,`Category changed to ${category}`);
      return current;
    });
    refreshUser(t.user_id);res.json({ok:true});
  });
  app.post('/api/admin/tickets/:id/close',platform,(req,res)=>{
    const t=transaction(()=>{
      const current=ticket(req.params.id);
      if(current.status==='closed')return current;
      if(current.version!==req.body.version)fail(409,'This ticket has changed. Refresh it before closing.');
      run("UPDATE support_tickets SET status='closed',updated_at=?,version=version+1 WHERE id=?",Date.now(),current.id);
      event(current.id,req.user.id,'Ticket closed');
      return current;
    });
    refreshUser(t.user_id);res.json({ok:true});
  });
  app.post('/api/admin/tickets/:id/replies',platform,limit,parseImage,(req,res)=>{
    const t=ticket(req.params.id),attachment=image(req),value=messageBody(req,attachment);
    if(t.status==='closed')fail(409,'The ticket is closed. The user can reopen it by replying.');
    const message=transaction(()=>reply(t,req.user,value,attachment));
    deliver(t);res.status(201).json({message});
  });
  app.post('/api/admin/tickets/:id/notes',platform,limit,(req,res)=>{
    const t=ticket(req.params.id),value=text(req.body.body,'note',4000),id=randomUUID();
    transaction(()=>{
      run('INSERT INTO support_ticket_notes VALUES (?,?,?,?,?)',id,t.id,req.user.id,vault.seal('support-note',id,value),Date.now());
      event(t.id,req.user.id,'Internal note added');
    });
    res.status(201).json({ok:true});
  });
  function readImage(req,res,admin){
    privateResponse(res);
    const item=one(`SELECT i.*,m.message_id AS vault_id FROM support_ticket_images i
      JOIN support_ticket_messages m ON m.id=i.message_id JOIN support_tickets t ON t.id=m.ticket_id
      WHERE i.message_id=? AND (?=1 OR t.user_id=?)`,req.params.id,admin?1:0,req.user.id);
    if(!item)fail(404,'Image not found.');
    res.set('X-Content-Type-Options','nosniff').type(item.mime)
      .send(Buffer.from(vault.open('support-image',item.vault_id,item.contents),'base64'));
  }
  app.get('/api/support/images/:id',(req,res)=>readImage(req,res,false));
  app.get('/api/admin/support/images/:id',platform,(req,res)=>readImage(req,res,true));
  return {unreadCount};
}

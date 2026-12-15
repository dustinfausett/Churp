import {hasAccountEmail} from './account-security.js';
import {reportingDay} from './admin-periods.js';

const searchable = {
  name:'text', first_name:'text', last_name:'text', username:'text', status:'choice', reportCount:'number', signup:'date', lastActive:'date',
  treesJoined:'number', treesOwned:'number', email:'text', recovery:'choice',
  signIn:'choice', ageGroup:'choice', parentLink:'choice', access:'choice', id:'exact',
};

function filters(query) {
  const clauses = [], values = [];
  for (const [key, type] of Object.entries(searchable)) {
    const input = query[key];
    if (typeof input !== 'string' || !input.trim()) continue;
    const value = input.trim().slice(0, 254);
    if (key==='treesJoined'&&!/^\d{1,9}(?:\.\.\d{1,9})?$/.test(value)) {
      clauses.push(`EXISTS(SELECT 1 FROM community_members cm JOIN communities c ON c.id=cm.community_id
        WHERE cm.user_id=directory.id AND c.archived_at IS NULL AND instr(lower(c.name),lower(?))>0)`);
      values.push(value.replace(/^name:\s*/i,'')||value);
    } else if (type === 'date' && value === 'none') {
      clauses.push(`${key} IS NULL`);
    } else if (type === 'date' || type === 'number') {
      const [first, last = first] = value.split('..');
      const valid = type === 'date' ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{1,9}$/;
      if (!valid.test(first) || !valid.test(last) || value.split('..').length > 2) {
        return {error: type === 'date' ? 'Use YYYY-MM-DD or YYYY-MM-DD..YYYY-MM-DD.' : 'Enter a count or a range like 1..5.'};
      }
      const range = type === 'number' ? [Number(first), Number(last)] : [first, last];
      if (range[0] > range[1]) return {error:'Enter the start of the range before the end.'};
      clauses.push(`${key} BETWEEN ? AND ?`);
      values.push(...range);
    } else if (type === 'text') {
      clauses.push(`instr(lower(COALESCE(${key}, '')), lower(?)) > 0`);
      values.push(value);
    } else {
      clauses.push(`${key} = ? COLLATE NOCASE`);
      values.push(value);
    }
  }
  return {where: clauses.length ? 'WHERE ' + clauses.join(' AND ') : '', values};
}

export function installAdminUsers({app, db, isPlatformAdmin}) {
  app.get('/api/admin/users/:id/trees',(req,res)=>{
    res.set('Cache-Control','private, no-store');
    if(!isPlatformAdmin(req.user.id))return res.status(403).json({error:'Churp platform admin access is required.'});
    if(!db.prepare('SELECT 1 FROM users WHERE id=? AND deleted_at IS NULL').get(req.params.id)){
      return res.status(404).json({error:'This account is no longer available.'});
    }
    const trees=db.prepare(`SELECT c.id,c.name FROM community_members m JOIN communities c ON c.id=m.community_id
      WHERE m.user_id=? AND c.archived_at IS NULL ORDER BY c.name COLLATE NOCASE,c.id`).all(req.params.id);
    res.json({trees});
  });
  app.get('/api/admin/access',(req,res)=>{
    res.set('Cache-Control','private, no-store');
    if(!isPlatformAdmin(req.user.id))return res.status(403).json({error:'Churp platform admin access is required.'});
    res.json({ok:true,first_name:req.user.first_name,last_name:req.user.last_name,account_email_present:hasAccountEmail(req.user)});
  });
  app.patch('/api/admin/users/:id/admin-rights',(req,res)=>{
    if(!isPlatformAdmin(req.user.id))return res.status(403).json({error:'Churp platform admin access is required.'});
    if(typeof req.body.enabled!=='boolean')return res.status(400).json({error:'Choose whether to grant admin rights.'});
    const target=db.prepare('SELECT id FROM users WHERE id=? AND deleted_at IS NULL').get(req.params.id);
    if(!target)return res.status(404).json({error:'This account is no longer available.'});
    if(req.body.enabled){
      if(db.prepare('SELECT 1 FROM account_suspensions WHERE user_id=? AND lifted_at IS NULL AND (until_at IS NULL OR until_at>?)').get(target.id,Date.now())){
        return res.status(409).json({error:'Lift the suspension before granting admin rights.'});
      }
      db.prepare('INSERT OR IGNORE INTO report_reviewers(user_id) VALUES (?)').run(target.id);
    }else if(isPlatformAdmin(target.id)){
      const removed=db.prepare(`DELETE FROM report_reviewers WHERE user_id=? AND EXISTS(
        SELECT 1 FROM report_reviewers r JOIN users u ON u.id=r.user_id
        WHERE r.user_id<>? AND u.deleted_at IS NULL
      )`).run(target.id,target.id);
      if(!removed.changes)return res.status(409).json({error:'Churp needs at least one active platform admin.'});
    }
    res.set('Cache-Control','private, no-store').json({enabled:req.body.enabled});
  });
  app.get('/api/admin/users', (req, res) => {
    if (!isPlatformAdmin(req.user.id)) return res.status(403).json({error:'Churp platform admin access is required.'});
    res.set('Cache-Control','private, no-store');
    const {where,values,error}=filters(req.query);
    if (error) return res.status(400).json({error});
    const sort=typeof req.query.sort==='string' && Object.hasOwn(searchable,req.query.sort) ? req.query.sort : 'signup';
    const direction=req.query.direction==='asc' ? 'ASC' : 'DESC';
    const size=[25,50,100].includes(Number(req.query.size)) ? Number(req.query.size) : 25;
    const requested=typeof req.query.page==='string' && /^\d{1,9}$/.test(req.query.page) ? Number(req.query.page) : 1;
    const today=reportingDay(Date.now());
    const source=`WITH directory AS (
      SELECT u.id,u.first_name,u.last_name,
        CASE WHEN u.deleted_at IS NULL THEN u.name ELSE 'Deleted account' END AS name,
        CASE WHEN u.deleted_at IS NULL THEN u.username END AS username,
        CASE WHEN EXISTS(SELECT 1 FROM account_suspensions s WHERE s.user_id=u.id AND s.lifted_at IS NULL
          AND (s.until_at IS NULL OR s.until_at>unixepoch('subsec')*1000)) THEN 'Suspended' ELSE 'Active' END AS status,
        (SELECT COUNT(*) FROM safety_reports r WHERE r.sender_id=u.id AND r.status IN ('open','in_review','resolved')) AS reportCount,
        substr(u.created_at,1,10) AS signup,
        (SELECT max(a.day) FROM admin_activity a WHERE a.user_id=u.id AND u.deleted_at IS NULL) AS lastActive,
        (SELECT count(*) FROM community_members m JOIN communities c ON c.id=m.community_id
          WHERE m.user_id=u.id AND c.archived_at IS NULL) AS treesJoined,
        (SELECT count(*) FROM communities c WHERE c.owner_id=u.id AND c.archived_at IS NULL) AS treesOwned,
        COALESCE(u.email,u.pending_email) AS email,
        (u.email IS NULL AND u.pending_email IS NOT NULL) AS emailPending,
        CASE WHEN u.email_verified_at IS NOT NULL AND u.email IS NOT NULL THEN 'Verified'
          WHEN u.email IS NOT NULL OR u.pending_email IS NOT NULL THEN 'Unverified' ELSE 'None' END AS recovery,
        CASE WHEN u.password IS NOT NULL AND u.google_id IS NOT NULL THEN 'Password and Google'
          WHEN u.password IS NOT NULL THEN 'Password' WHEN u.google_id IS NOT NULL THEN 'Google' ELSE 'None' END AS signIn,
        CASE WHEN u.birth_date IS NULL THEN 'Unknown'
          WHEN date(u.birth_date,'+18 years','floor') <= ? THEN 'Adult' ELSE 'Minor' END AS ageGroup,
        CASE WHEN EXISTS(SELECT 1 FROM family_links f WHERE f.child_id=u.id AND f.status='active') THEN 'Linked'
          WHEN EXISTS(SELECT 1 FROM family_links f WHERE f.child_id=u.id AND f.status='pending') THEN 'Pending'
          ELSE 'Unlinked' END AS parentLink,
        CASE WHEN u.deleted_at IS NULL AND EXISTS(SELECT 1 FROM report_reviewers r WHERE r.user_id=u.id)
          THEN 'Platform admin' ELSE 'Standard user' END AS access
      FROM users u WHERE u.deleted_at IS NULL
    )`;
    const total=db.prepare(`${source} SELECT count(*) AS total FROM directory ${where}`).get(today,...values).total;
    const page=Math.min(Math.max(1,requested),Math.max(1,Math.ceil(total/size)));
    const rows=db.prepare(`${source} SELECT * FROM directory ${where}
      ORDER BY ${sort} IS NULL, ${sort} COLLATE NOCASE ${direction}, id
      LIMIT ? OFFSET ?`).all(today,...values,size,(page-1)*size);
    res.json({rows,total,page,size});
  });
}

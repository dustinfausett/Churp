import {treeDisplayName} from './profile-names.js';
import {historyPeriods,periods,reportingWindow} from './admin-periods.js';

const activityKinds="'chat','poll','poll_vote','rsvp','rsvp_response','assignments','document','sheet'";
const iso=time=>new Date(time).toISOString();
const fields={
  name:'text',ownerFirst:'text',ownerLast:'text',created:'date',members:'number',active:'number',
  participation:'number',messages:'number',lastActivity:'date',branches:'number',
  nests:'number',activeNests:'number',
};

export function installAdminTrees({app,db,isPlatformAdmin,transaction,refresh}){
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_tree_dashboard_config(id INTEGER PRIMARY KEY CHECK(id=1), started_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS admin_nest_creations(
      nest_id TEXT PRIMARY KEY, tree_id TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS admin_nest_creation_tree ON admin_nest_creations(tree_id,created_at);
    CREATE TRIGGER IF NOT EXISTS admin_nest_created AFTER INSERT ON groups
    BEGIN
      INSERT INTO admin_nest_creations VALUES(new.id,new.community_id,CAST(unixepoch('subsec')*1000 AS INTEGER));
    END;
  `);
  const nestTrackingStart=Date.now();
  db.prepare("INSERT OR IGNORE INTO admin_tree_dashboard_config VALUES (1,?)").run(nestTrackingStart);
  const trackedSince=db.prepare('SELECT started_at FROM admin_tree_dashboard_config WHERE id=1').get().started_at;
  function admin(req,res,next){
    res.set('Cache-Control','private, no-store');
    if(!isPlatformAdmin(req.user.id))return res.status(403).json({error:'Churp platform admin access is required.'});
    if(!periods.includes(req.query.period??'month'))return res.status(400).json({error:'Choose day, week, month or year.'});
    next();
  }
  app.get('/api/admin/trees',admin,(req,res)=>{
    const now=Date.now(),[start,end]=reportingWindow(now,req.query.period??'month').current;
    const clauses=[],args=[];
    for(const [key,type] of Object.entries(fields)){
      const input=typeof req.query[key]==='string'?req.query[key].trim().slice(0,120):'';
      if(!input)continue;
      if(type==='number'||type==='date'){
        const pieces=input.split('..'),[first,last=first]=pieces;
        const pattern=type==='number'?/^\d{1,9}(?:\.\d{1,2})?$/:/^\d{4}-\d{2}-\d{2}$/;
        if(pieces.length>2||!pattern.test(first)||!pattern.test(last))return res.status(400).json({error:`Enter a valid value or range for ${key}.`});
        clauses.push(`${key} BETWEEN ? AND ?`);
        args.push(...(type==='number'?[Number(first),Number(last)]:[first,last]));
      }else{
        clauses.push(type==='text'?`instr(lower(coalesce(${key},'')),lower(?))>0`:`${key}=?`);
        args.push(input);
      }
    }
    const where=clauses.length?'WHERE '+clauses.join(' AND '):'';
    const sort=typeof req.query.sort==='string'&&Object.hasOwn(fields,req.query.sort)?req.query.sort:'name';
    const direction=req.query.direction==='desc'?'DESC':'ASC',size=25;
    const params=[iso(start),iso(end),...args];
    const directory=`WITH usage AS (
      SELECT g.community_id,COUNT(DISTINCT CASE WHEN cm.user_id IS NOT NULL THEN m.user_id END) AS active,COUNT(DISTINCT g.id) AS activeNests,
        SUM(CASE WHEN m.message_kind IN ('poll_vote','rsvp_response') THEN 0 ELSE 1 END) AS messages,
        MAX(m.created_at) AS lastActivity
      FROM messages m JOIN groups g ON g.id=m.group_id
      LEFT JOIN community_members cm ON cm.community_id=g.community_id AND cm.user_id=m.user_id
      WHERE m.created_at>=? AND m.created_at<? AND m.deleted=0 AND m.message_kind IN (${activityKinds})
      GROUP BY g.community_id
    ), counts AS (
      SELECT c.id,c.name,u.first_name AS ownerFirst,u.last_name AS ownerLast,u.username AS ownerUsername,u.id AS ownerId,
        CASE WHEN u.deleted_at IS NULL THEN 1 ELSE 0 END AS ownerAvailable,
        date(t.happened_at/1000,'unixepoch') AS created,
        (SELECT COUNT(*) FROM community_members cm WHERE cm.community_id=c.id) AS members,
        coalesce(usage.active,0) AS active,coalesce(usage.messages,0) AS messages,
        substr(usage.lastActivity,1,10) AS lastActivity,
        (SELECT COUNT(*) FROM subcommunities b WHERE b.community_id=c.id) AS branches,
        (SELECT COUNT(*) FROM groups g WHERE g.community_id=c.id) AS nests,
        coalesce(usage.activeNests,0) AS activeNests,c.archived_at AS archivedAt
      FROM communities c JOIN users u ON u.id=c.owner_id
      LEFT JOIN usage ON usage.community_id=c.id LEFT JOIN admin_tree_creations t ON t.tree_id=c.id
      WHERE c.archived_at IS ${req.query.view==='archived'?'NOT NULL':'NULL'}
    ), directory AS (
      SELECT *,CASE WHEN members>0 THEN round(100.0*active/members,1) END AS participation FROM counts
    )`;
    const total=db.prepare(`${directory} SELECT COUNT(*) AS total FROM directory ${where}`).get(...params).total;
    const wanted=/^\d{1,9}$/.test(req.query.page??'')?Number(req.query.page):1;
    const page=Math.min(Math.max(1,wanted),Math.max(1,Math.ceil(total/size)));
    const rows=db.prepare(`${directory} SELECT * FROM directory ${where}
      ORDER BY ${sort} IS NULL,${sort} COLLATE NOCASE ${direction},id LIMIT ? OFFSET ?`).all(...params,size,(page-1)*size);
    res.json({rows,total,page,size});
  });
  app.get('/api/admin/trees/:id/members',admin,(req,res)=>{
    const tree=db.prepare('SELECT id FROM communities WHERE id=?').get(req.params.id);
    if(!tree)return res.status(404).json({error:'This Tree is no longer available.'});
    const members=db.prepare(`SELECT u.id,${treeDisplayName('u','m.community_id')} AS name,u.username,m.role FROM community_members m
      JOIN users u ON u.id=m.user_id WHERE m.community_id=? AND u.deleted_at IS NULL
      ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,name COLLATE NOCASE,u.id`).all(tree.id);
    res.json({members});
  });
  app.post('/api/admin/trees/:id/archive',admin,(req,res)=>{
    const tree=db.prepare('SELECT id,archived_at FROM communities WHERE id=?').get(req.params.id);
    if(!tree)return res.status(404).json({error:'This Tree is no longer available.'});
    if(!tree.archived_at){
      transaction(()=>{
        db.prepare('UPDATE communities SET archived_at=? WHERE id=? AND archived_at IS NULL').run(Date.now(),tree.id);
        db.prepare('UPDATE users SET last_community_id=NULL WHERE last_community_id=?').run(tree.id);
      });
      refresh(tree.id);
    }
    res.json({archived:true});
  });
  app.get('/api/admin/trees/:id/statistics',admin,(req,res)=>{
    const row=db.prepare(`SELECT c.id,c.name,c.description,u.first_name AS ownerFirst,u.last_name AS ownerLast,u.username AS ownerUsername,c.archived_at AS archivedAt,
      t.happened_at AS createdAt,(SELECT COUNT(*) FROM community_members WHERE community_id=c.id) AS members,
      (SELECT COUNT(*) FROM subcommunities WHERE community_id=c.id) AS branches,
      (SELECT COUNT(*) FROM groups WHERE community_id=c.id) AS nests
      FROM communities c JOIN users u ON u.id=c.owner_id LEFT JOIN admin_tree_creations t ON t.tree_id=c.id WHERE c.id=?`).get(req.params.id);
    if(!row)return res.status(404).json({error:'This Tree is no longer available.'});
    const activity=db.prepare(`SELECT COUNT(DISTINCT CASE WHEN cm.user_id IS NOT NULL THEN m.user_id END) AS active,COUNT(DISTINCT g.id) AS activeNests,
      COUNT(CASE WHEN m.message_kind NOT IN ('poll_vote','rsvp_response') THEN 1 END) AS messages
      FROM groups g JOIN messages m ON m.group_id=g.id
      LEFT JOIN community_members cm ON cm.community_id=g.community_id AND cm.user_id=m.user_id
      WHERE g.community_id=? AND m.created_at>=? AND m.created_at<? AND m.deleted=0 AND m.message_kind IN (${activityKinds})`);
    const nests=db.prepare('SELECT COUNT(*) AS total FROM admin_nest_creations WHERE tree_id=? AND created_at>=? AND created_at<?');
    const period=req.query.period??'month';
    const series=historyPeriods(Date.now(),period,period==='year'?5:12).map(({label,range:[start,end],complete})=>{
      const usage=activity.get(row.id,iso(start),iso(end));
      return {label,complete,...usage,nests:start<trackedSince&&(!row.createdAt||row.createdAt<trackedSince)?null:nests.get(row.id,start,end).total,
        participation:row.members?Math.round(1000*usage.active/row.members)/10:null};
    });
    res.json({tree:row,series});
  });
}

import {installAdminUsers} from './admin-users.js';
import {historyPeriods, periods, reportingDay, reportingWindow, retentionWindow, zone} from './admin-periods.js';

const signup = 'SELECT COUNT(*) AS value FROM users WHERE created_at>=? AND created_at<?';
const nestMessages = "SELECT COUNT(*) AS value FROM messages WHERE created_at>=? AND created_at<? AND message_kind IN ('chat','poll','rsvp','assignments','document','sheet')";
const privateMessages = 'SELECT COUNT(*) AS value FROM private_messages WHERE created_at>=? AND created_at<?';
const iso = values => values.map(time=>new Date(time).toISOString());
const sevenDays = 7 * 86400000;

export function installAdminOverview({app,db,isPlatformAdmin,sessionAge}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_metrics_config (
      id INTEGER PRIMARY KEY CHECK(id=1), started_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_activity (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, first_at INTEGER NOT NULL,
      PRIMARY KEY(user_id,day)
    );
    CREATE INDEX IF NOT EXISTS admin_activity_time ON admin_activity(first_at,user_id);
    CREATE TABLE IF NOT EXISTS admin_first_actions (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, happened_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_tree_creations (tree_id TEXT PRIMARY KEY, happened_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS admin_tree_creation_time ON admin_tree_creations(happened_at);
    CREATE TABLE IF NOT EXISTS admin_schedule_outcomes (
      id INTEGER PRIMARY KEY, happened_at INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('sent','held'))
    );
    CREATE INDEX IF NOT EXISTS admin_schedule_outcome_time ON admin_schedule_outcomes(happened_at,state);
    CREATE INDEX IF NOT EXISTS admin_signup_time ON users(created_at);
    CREATE INDEX IF NOT EXISTS admin_nest_message_time ON messages(created_at);
    CREATE INDEX IF NOT EXISTS admin_private_message_time ON private_messages(created_at);
    CREATE TRIGGER IF NOT EXISTS admin_schedule_outcome AFTER UPDATE OF state ON scheduled_parts
    WHEN old.state<>new.state AND new.state IN ('sent','held')
    BEGIN
      INSERT INTO admin_schedule_outcomes(happened_at,state)
      VALUES (CAST(unixepoch('subsec') * 1000 AS INTEGER),new.state);
    END;
  `);
  db.prepare('INSERT OR IGNORE INTO admin_metrics_config VALUES (1,?)').run(Date.now());
  installAdminUsers({app,db,isPlatformAdmin});
  const since=db.prepare('SELECT started_at FROM admin_metrics_config WHERE id=1').get().started_at;
  const statements = new Map();
  const query=sql=>{
    if(!statements.has(sql)) statements.set(sql,db.prepare(sql));
    return statements.get(sql);
  };
  const count=(sql,...args)=>query(sql).get(...args).value;
  const track=(range,fn)=>range[1]<=since ? null : fn([Math.max(range[0],since),range[1]]);
  const reportCount=range=>count('SELECT COUNT(*) AS value FROM safety_reports WHERE created_at>=? AND created_at<?',...range);
  const outcomeCount=(range,state)=>count('SELECT COUNT(*) AS value FROM admin_schedule_outcomes WHERE happened_at>=? AND happened_at<? AND state=?',...range,state);
  function active(range){
    const tracked='SELECT user_id FROM admin_activity WHERE first_at>=? AND first_at<?';
    if(range[0]>=since)return count(`SELECT COUNT(DISTINCT user_id) AS value FROM (${tracked})`,...range);
    const end=Math.min(range[1],since), historic=iso([range[0],end]);
    return count(`SELECT COUNT(*) AS value FROM (
      ${tracked}
      UNION SELECT user_id FROM messages WHERE created_at>=? AND created_at<?
      UNION SELECT user_id FROM private_messages WHERE created_at>=? AND created_at<?
      UNION SELECT user_id FROM sessions WHERE expires_at>=? AND expires_at<?
    )`,...range,...historic,...historic,range[0]+sessionAge,end+sessionAge);
  }
  const signups=range=>count(signup,...iso(range));
  const trees=range=>track(range,r=>count('SELECT COUNT(*) AS value FROM admin_tree_creations WHERE happened_at>=? AND happened_at<?',...r));
  const messages=range=>count(nestMessages,...iso(range))+count(privateMessages,...iso(range));
  const attention=range=>track(range,r=>reportCount(r)+outcomeCount(r,'held'));
  function activeTrees(range) {
    return count(`SELECT COUNT(*) AS value FROM (
      SELECT g.community_id FROM messages m JOIN groups g ON g.id=m.group_id
      WHERE m.created_at>=? AND m.created_at<?
        AND m.message_kind IN ('chat','poll','poll_vote','rsvp','rsvp_response','assignments','document','sheet')
      GROUP BY g.community_id HAVING COUNT(DISTINCT m.user_id)>=2)`,...iso(range));
  }
  function activation(range, now) {
    const from = Math.max(range[0],since), to = Math.min(range[1],now-sevenDays);
    if (from>=to) return null;
    const eligible = iso([from,to]);
    const row=query(`SELECT COUNT(*) AS signed_up,
      COUNT(CASE WHEN EXISTS(SELECT 1 FROM admin_activity a WHERE a.user_id=u.id
        AND a.first_at BETWEEN unixepoch(u.created_at,'subsec')*1000 AND unixepoch(u.created_at,'subsec')*1000+?) THEN 1 END) AS setup,
      COUNT(CASE WHEN f.happened_at BETWEEN unixepoch(u.created_at,'subsec')*1000 AND unixepoch(u.created_at,'subsec')*1000+? THEN 1 END) AS activated
      FROM users u LEFT JOIN admin_first_actions f ON f.user_id=u.id WHERE u.created_at>=? AND u.created_at<?`).get(sevenDays,sevenDays,...eligible);
    return {signedUp:row.signed_up,setup:row.setup,activated:row.activated};
  }
  function retention(bucket, now) {
    const users=query('SELECT id,created_at FROM users WHERE created_at>=? AND created_at<?').all(...iso(bucket.range));
    const cells=[0,1,2,3].map(milestone=>{
      const windows=users.map(user=>{
        const [first,last]=retentionWindow(Date.parse(user.created_at),milestone);
        return {id:user.id,first,last};
      });
      if(!windows.length) return {status:'empty'};
      if(windows.some(window=>window.last>now)) return {status:'pending'};
      if(windows.some(window=>window.first<since)) return {status:'untracked'};
      const returned=count(`SELECT COUNT(*) AS value FROM json_each(?) cohort
        WHERE EXISTS(SELECT 1 FROM admin_activity a WHERE a.user_id=json_extract(cohort.value,'$.id')
          AND a.day>=json_extract(cohort.value,'$.startDay') AND a.day<json_extract(cohort.value,'$.endDay'))`,
        JSON.stringify(windows.map(({id,first,last})=>({id,startDay:reportingDay(first),endDay:reportingDay(last)}))));
      return {status:'measured',rate:returned/users.length};
    });
    return {label:bucket.label,size:users.length,cells};
  }
  const cards={signups,active,trees,messages,attention};
  const keys=[...Object.keys(cards),'growth','usage','retention','activation','community','premium','delivery','safety'];

  app.post('/api/activity',(req,res)=>{
    const time=Date.now();
    query('INSERT OR IGNORE INTO admin_activity(user_id,day,first_at) VALUES (?,?,?)').run(req.user.id,reportingDay(time),time);
    res.json({ok:true});
  });
  app.get('/api/admin/overview',(req,res)=>{
    if(!isPlatformAdmin(req.user.id)) return res.status(403).json({error:'Churp platform admin access is required.'});
    const now=Date.now(), global=req.query.period??'day';
    const choices=Object.fromEntries(keys.map(key=>[key,req.query[key]??global]));
    if(!periods.includes(global)||Object.values(choices).some(value=>!periods.includes(value)))return res.status(400).json({error:'Choose day, week, month or year.'});
    const window=key=>reportingWindow(now,choices[key]);
    const buckets=(key,limit)=>historyPeriods(now,choices[key],choices[key]==='year'?Math.min(5,limit):limit);
    const series=(key,fn)=>buckets(key,12).map(({label,range,complete})=>({label,value:fn(range),complete}));
    const delivery=window('delivery').current, safety=window('safety').current;
    const successful=outcomeCount(delivery,'sent'), held=outcomeCount(delivery,'held');
    const backup=app.locals.backups?.snapshot();
    const workload=query("SELECT COUNT(*) AS open,MIN(created_at) AS oldest FROM safety_reports WHERE status IN ('open','in_review')").get();
    const snapshots=Object.fromEntries(Object.entries(cards).map(([key,fn])=>{
      const {current,previous}=window(key);
      const needsTracking=['active','trees','attention'].includes(key);
      const comparable=!needsTracking||previous[0]>=since;
      return [key,{current:fn(current),previous:comparable?fn(previous):null}];
    }));
    for(const key of ['active','trees']){
      snapshots[key].partial=window(key).current[0]<since;
    }
    if(snapshots.trees.partial){
      snapshots.trees.undated=count(`SELECT COUNT(*) AS value FROM communities c
        WHERE NOT EXISTS(SELECT 1 FROM admin_tree_creations t WHERE t.tree_id=c.id)`);
    }
    snapshots.messages.breakdown={
      nest:count(nestMessages,...iso(window('messages').current)),
      private:count(privateMessages,...iso(window('messages').current)),
    };
    res.json({
      updatedAt:now,trackingSince:since,timeZone:zone,choices,cards:snapshots,
      growth:series('growth',signups),usage:series('usage',active),community:series('community',activeTrees),
      retention:buckets('retention',8).filter(bucket=>bucket.complete).reverse().map(bucket=>retention(bucket,now)),
      activation:activation(reportingWindow(now-sevenDays,choices.activation).current,now),
      premium:{connected:false},
      delivery:{databaseOnline:true,successRate:successful+held?successful/(successful+held):null,lastBackup:backup?.last_verified_at??null},
      safety:{open:workload.open,oldest:workload.oldest,newReports:reportCount(safety)},
      issues:{open:workload.open,held:count("SELECT COUNT(*) AS value FROM scheduled_parts WHERE state='held'")},
    });
  });

  return {
    recordTree(id) { query('INSERT INTO admin_tree_creations VALUES (?,?)').run(id,Date.now()); },
    recordAction(userId) {
      const time=Date.now();
      query('INSERT OR IGNORE INTO admin_activity VALUES (?,?,?)').run(userId,reportingDay(time),time);
      query('INSERT OR IGNORE INTO admin_first_actions VALUES (?,?)').run(userId,time);
    },
  };
}

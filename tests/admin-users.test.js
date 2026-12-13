import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {installAdminUsers} from '../server/admin-users.js';

test('user directory requires platform access and counts combined filters before pagination', t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE users(id TEXT, name TEXT, username TEXT, deleted_at INTEGER, created_at TEXT, email TEXT,
      email_verified_at INTEGER, pending_email TEXT, password TEXT, google_id TEXT, birth_date TEXT);
    CREATE TABLE admin_activity(user_id TEXT, day TEXT);
    CREATE TABLE community_members(user_id TEXT, community_id TEXT);
    CREATE TABLE communities(id TEXT, owner_id TEXT, archived_at INTEGER);
    CREATE TABLE family_links(child_id TEXT, status TEXT);
    CREATE TABLE report_reviewers(user_id TEXT);
    INSERT INTO users VALUES ('admin','Churp Admin','admin',NULL,'2025-01-01',NULL,NULL,NULL,'hash',NULL,'1980-06-01');
    INSERT INTO users VALUES ('deleted','Former User','reserved',1,'2025-01-01',NULL,NULL,NULL,NULL,NULL,NULL);
    INSERT INTO admin_activity VALUES ('admin','2025-10-01');
    INSERT INTO report_reviewers VALUES ('admin');
    INSERT INTO communities VALUES ('tree','admin',NULL);
    INSERT INTO community_members VALUES ('admin','tree');
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<30)
    INSERT INTO users SELECT 'user-'||i,'Demo User '||i,'demo'||i,NULL,'2025-02-01',NULL,NULL,NULL,NULL,'google-'||i,NULL FROM n;
  `);
  let handle;
  installAdminUsers({app:{get(path,fn){assert.equal(path,'/api/admin/users');handle=fn;}},db,isPlatformAdmin:id=>id==='admin'});
  function request(query,id='admin'){
    const output={status:200};
    handle({query,user:{id}},{status(code){output.status=code;return this;},set(){},json(body){output.body=body;}});
    return output;
  }
  assert.equal(request({},'member').status,403);
  assert.equal(request({treesJoined:'hello'}).status,400);
  const result=request({status:'Active',name:'demo',treesJoined:'0..1',page:'2'}).body;
  assert.equal(result.total,30);
  assert.equal(result.rows.length,5);
  assert.equal(request({lastActive:'2025-10-01',treesJoined:'1'}).body.rows[0].id,'admin');
  const deleted=request({status:'Deleted'}).body.rows[0];
  assert.equal(deleted.name,'Deleted account');
  assert.equal(deleted.username,null);
});

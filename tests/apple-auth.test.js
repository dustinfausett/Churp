import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.js';

test('Apple relay email, one-time sign-in challenges and account deletion', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'churp-apple-'));
  const signed = { sub: 'stable-apple-id', email: 'example@privaterelay.appleid.com', email_verified: 'true', refreshToken: 'fixture-refresh' };
  const revoked = [];
  const serverApp = createApp({
    dataDir, testing: true, production: false, mailer: null,
    appleProvider: {
      authorize: async ({ identityToken, nonce }) => {
        if (identityToken !== nonce) throw new Error('wrong nonce');
        return signed;
      },
      revoke: async value => { revoked.push(value); },
    },
  });
  const server = serverApp.app.listen(0, '127.0.0.1');
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    serverApp.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const root = 'http://127.0.0.1:' + server.address().port + '/api';
  let cookie = '';
  async function request(path, body, method = 'POST') {
    const response = await fetch(root + path, {
      method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });
    const session = response.headers.get('set-cookie');
    if (session) cookie = session.split(';')[0];
    return { status: response.status, body: await response.json() };
  }
  async function challenge(path, body) {
    const result = await request(path + '/challenge', body);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.nonce;
  }
  const login = '/auth/apple';
  const credential = nonce => ({ nonce, identityToken: nonce, authorizationCode: 'fixture-code' });
  const unknown = await challenge(login, {});
  assert.equal((await request(login, credential(unknown))).status, 409);
  const invalid = await challenge(login, { createAccount: true });
  assert.equal((await request(login, { ...credential(invalid), identityToken: 'different-nonce' })).status, 401);
  assert.equal((await request(login, credential(invalid))).status, 403);

  const signUp = await challenge(login, { createAccount: true });
  const registered = await request(login, { ...credential(signUp), firstName: 'Avery', lastName: 'Example' });
  assert.equal(registered.status, 200, JSON.stringify(registered.body));
  const user = registered.body.user;
  assert.equal(user.has_apple, true);
  assert.equal(user.account_email_present, true);
  assert.equal(user.has_password, false);
  assert.equal(user.first_name, 'Avery');
  assert.equal((await request(login, credential(signUp))).status, 403);

  cookie = '';
  delete signed.email;
  delete signed.email_verified;
  const signIn = await challenge(login, {});
  assert.equal((await request(login, credential(signIn))).body.user?.id, user.id);
  const deletion = '/me/deletion/apple';
  const proof = await challenge(deletion, {});
  const approved = await request(deletion, credential(proof));
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const deleted = await request('/me/deletion', { confirmation: 'DELETE', deletion_token: approved.body.deletion_token }, 'DELETE');
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  assert.deepEqual(revoked, ['fixture-refresh']);
  assert.equal(serverApp.db.prepare('SELECT apple_id FROM users WHERE id=?').get(user.id).apple_id, null);
});

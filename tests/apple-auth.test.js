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

test('Apple web callback is single-use and opens the same account as native sign-in', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'churp-apple-web-'));
  const profile = { sub: 'grouped-apple-subject', email: 'grouped@privaterelay.appleid.com', email_verified: true, refreshToken: 'web-refresh' };
  const revoked = [];
  const serverApp = createApp({
    dataDir, testing: true, production: false, mailer: null,
    appleProvider: {
      webClientId: 'com.churptree.web',
      webOrigin: 'https://app.churptree.com',
      webAuthorizationUrl: ({ state }) => 'https://appleid.apple.com/auth/authorize?state=' + state,
      authorizeWeb: async ({ authorizationCode }) => {
        assert.equal(authorizationCode, 'fixture-web-code');
        return profile;
      },
      authorize: async () => ({ ...profile, refreshToken: 'native-refresh' }),
      revoke: async (...args) => { revoked.push(args); },
    },
  });
  const server = serverApp.app.listen(0, '127.0.0.1');
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    serverApp.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const root = 'http://127.0.0.1:' + server.address().port;
  let cookie = '';
  async function json(path, body, method = 'POST') {
    const response = await fetch(root + '/api' + path, {
      method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });
    const session = response.headers.get('set-cookie');
    if (session) cookie = session.split(';')[0];
    return { status: response.status, body: await response.json() };
  }
  function callback(state, fields) {
    return fetch(root + '/auth/apple/web/callback', {
      method: 'POST', redirect: 'manual',
      headers: { origin: 'https://appleid.apple.com', 'sec-fetch-site': 'cross-site' },
      body: new URLSearchParams({ state, ...fields }),
    });
  }

  const web = '/auth/apple/web';
  const pending = await json(web + '/challenge', { createAccount: true });
  assert.equal(pending.status, 200, JSON.stringify(pending.body));
  const { nonce, url } = pending.body;
  const state = new URL(url).searchParams.get('state');
  assert.notEqual(nonce, state);
  assert.equal((await json(web, { nonce })).status, 403);
  assert.equal((await json('/auth/apple', { nonce, identityToken: 'fixture' })).status, 403);
  assert.equal((await callback('bad-state', { code: 'fixture-web-code' })).status, 400);
  const returned = await callback(state, { code: 'fixture-web-code', user: JSON.stringify({ name: { firstName: 'Avery', lastName: 'Example' } }) });
  assert.equal(returned.status, 303);
  assert.equal(returned.headers.get('location'), '/?apple_return=1');
  assert.equal((await callback(state, { code: 'fixture-web-code' })).status, 400);
  const registered = await json(web, { nonce });
  assert.equal(registered.status, 200, JSON.stringify(registered.body));
  const user = registered.body.user;
  assert.equal(user.account_email_present, true);
  assert.equal(user.first_name, 'Avery');
  assert.equal((await json(web, { nonce })).status, 403);

  cookie = '';
  const native = await json('/auth/apple/challenge', {});
  const login = await json('/auth/apple', { nonce: native.body.nonce, identityToken: 'fixture', authorizationCode: 'fixture' });
  assert.equal(login.body.user?.id, user.id);
  cookie = '';
  const webLogin = await json(web + '/challenge', {});
  const loginState = new URL(webLogin.body.url).searchParams.get('state');
  assert.equal((await callback(loginState, { code: 'fixture-web-code' })).status, 303);
  assert.equal((await json(web, { nonce: webLogin.body.nonce })).body.user?.id, user.id);
  const deletion = '/me/deletion/apple/web';
  const proof = await json(deletion + '/challenge', {});
  const deletionState = new URL(proof.body.url).searchParams.get('state');
  assert.equal((await callback(deletionState, { code: 'fixture-web-code' })).status, 303);
  const confirmed = await json(deletion, { nonce: proof.body.nonce });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  const deleted = await json('/me/deletion', { confirmation: 'DELETE', deletion_token: confirmed.body.deletion_token }, 'DELETE');
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  assert.deepEqual(revoked.sort((a, b) => a[0].localeCompare(b[0])), [
    ['native-refresh', 'com.churptree.app'],
    ['web-refresh', 'com.churptree.web'],
  ]);
});

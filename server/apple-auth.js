import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { hash, passwordMatches, token } from './security.js';
import { urlencoded } from 'express';
import { keyVault } from './key-vault.js';

const issuer = 'https://appleid.apple.com';
const clientId = 'com.churptree.app';
const webCallbackPath = '/auth/apple/web/callback';
const lifetime = 5 * 60000;
const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

export function appleProvider(env = process.env) {
  const { CHURP_APPLE_TEAM_ID: team, CHURP_APPLE_KEY_ID: kid, CHURP_APPLE_PRIVATE_KEY: pem, CHURP_APPLE_WEB_CLIENT_ID: webClient, CHURP_APPLE_WEB_REDIRECT_URI: webReturn } = env;
  if (!team || !kid || !pem) return null;
  const privateKey = createPrivateKey(pem.replaceAll('\\n', '\n'));
  const webRedirect = webClient && webReturn ? new URL(webReturn) : null;
  if (webRedirect && (webRedirect.protocol !== 'https:' || webRedirect.pathname !== webCallbackPath || webRedirect.search || webRedirect.hash || webRedirect.username || webRedirect.password)) throw new Error('Invalid Apple web callback URI.');
  let keys = [], expires = 0, refreshed = 0;
  async function claims(jwt, audience = clientId) {
    const parts = typeof jwt === 'string' ? jwt.split('.') : [];
    if (parts.length !== 3 || jwt.length > 16000) throw new Error('Invalid identity token');
    const header = JSON.parse(Buffer.from(parts[0], 'base64url'));
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new Error('Invalid Apple signing algorithm');
    const now = Date.now();
    if (now >= expires || (!keys.some(key => key.kid === header.kid) && now - refreshed > 60000)) {
      const response = await fetch(issuer + '/auth/keys', { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('Apple signing keys unavailable');
      keys = (await response.json()).keys;
      refreshed = now;
      expires = now + 3600000;
    }
    const key = keys.find(key => key.kid === header.kid && key.kty === 'RSA' && key.alg === 'RS256');
    if (!key || !verify('RSA-SHA256', Buffer.from(parts.slice(0, 2).join('.')), createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw new Error('Invalid Apple signature');
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url'));
    if (payload.iss !== issuer || payload.aud !== audience || !Number.isFinite(payload.exp) || payload.exp <= Date.now() / 1000 || typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255) throw new Error('Invalid Apple claims');
    return payload;
  }
  function request(path, fields, audience = clientId) {
    const iat = Math.floor(Date.now() / 1000);
    const input = encode({ alg: 'ES256', kid }) + '.' + encode({ iss: team, sub: audience, aud: issuer, iat, exp: iat + 300 });
    const signature = sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' });
    return fetch(issuer + path, {
      method: 'POST',
      body: new URLSearchParams({ client_id: audience, client_secret: input + '.' + signature.toString('base64url'), ...fields }),
      signal: AbortSignal.timeout(10000),
    });
  }
  return {
    webClientId: webRedirect ? webClient : null,
    webOrigin: webRedirect?.origin,
    webAuthorizationUrl({ state, nonce }) {
      const params = new URLSearchParams({
        client_id: webClient, redirect_uri: webRedirect.href,
        response_type: 'code', response_mode: 'form_post', scope: 'name email', state, nonce,
      });
      return issuer + '/auth/authorize?' + params;
    },
    async authorizeWeb({ authorizationCode, nonce }) {
      const response = await request('/auth/token', {
        grant_type: 'authorization_code', code: authorizationCode, redirect_uri: webRedirect.href,
      }, webClient);
      if (!response.ok) throw new Error('Apple web authorization code rejected');
      const result = await response.json();
      const payload = await claims(result.id_token, webClient);
      if (payload.nonce !== nonce || typeof result.refresh_token !== 'string' || !result.refresh_token) throw new Error('Apple web authorization mismatch');
      return { ...payload, refreshToken: result.refresh_token };
    },
    async authorize({ identityToken, authorizationCode, nonce }) {
      const native = await claims(identityToken);
      if (native.nonce !== nonce) throw new Error('Apple nonce mismatch');
      const response = await request('/auth/token', { grant_type: 'authorization_code', code: authorizationCode });
      if (!response.ok) throw new Error('Apple authorization code rejected');
      const result = await response.json();
      const exchanged = await claims(result.id_token);
      if (exchanged.sub !== native.sub || (exchanged.nonce !== undefined && exchanged.nonce !== nonce) || typeof result.refresh_token !== 'string' || !result.refresh_token) throw new Error('Apple authorization mismatch');
      return { ...native, email: native.email ?? exchanged.email, email_verified: native.email_verified ?? exchanged.email_verified, refreshToken: result.refresh_token };
    },
    async revoke(refreshToken, audience = clientId) {
      const response = await request('/auth/revoke', { token: refreshToken, token_type_hint: 'refresh_token' }, audience);
      if (!response.ok) throw new Error('Apple revocation unavailable');
    },
  };
}

export function installAppleAuth({ app, db, auth, limited, session, transaction, refreshUser, dataDir, sessionAge, provider }) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const vault = () => keyVault(dataDir, !!one('SELECT 1 FROM users WHERE apple_refresh_token IS NOT NULL UNION ALL SELECT 1 FROM apple_revocations LIMIT 1'));
  const sessionHash = req => hash(req.cookies.gatherly_session || '');
  const current = req => one('SELECT u.*, s.expires_at AS session_expires_at FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires_at>? AND u.deleted_at IS NULL', sessionHash(req), Date.now());
  const configured = () => { if (!provider) fail(503, 'Sign in with Apple is temporarily unavailable.'); };
  let processing = false, closed = false;

  async function flushRevocations() {
    if (!provider || processing || closed) return;
    processing = true;
    try {
      const entries = db.prepare('SELECT * FROM apple_revocations ORDER BY next_attempt LIMIT 20').all();
      for (const entry of entries) {
        if (closed || entry.next_attempt > Date.now()) break;
        try {
          await provider.revoke(vault().open('apple', entry.vault_id ?? entry.id, entry.secret), entry.client_id ?? undefined);
          if (!closed) run('DELETE FROM apple_revocations WHERE id=?', entry.id);
        } catch {
          if (!closed) run('UPDATE apple_revocations SET next_attempt=? WHERE id=?', Date.now() + 300000, entry.id);
        }
      }
    } finally { processing = false; }
  }
  const timer = setInterval(() => { void flushRevocations(); }, 60000);
  timer.unref();

  function challenge(purpose, web = false) {
    return async (req, res) => {
      configured();
      if (web && (!provider.webClientId || (req.get('origin') && req.get('origin') !== provider.webOrigin))) fail(503, 'Apple sign-in is unavailable at this web address.');
      const signedIn = purpose === 'link' || purpose === 'delete';
      if (signedIn && purpose === 'link' && req.user.apple_id) fail(409, 'An Apple account is already connected.');
      if (purpose === 'delete' && !req.user.apple_id) fail(400, 'This account has no Apple sign-in.');
      if (purpose === 'link' && req.user.password && (typeof req.body.currentPassword !== 'string' || req.body.currentPassword.length > 128 || !await passwordMatches(req.body.currentPassword, req.user.password))) fail(403, 'Confirm your current password to connect Apple.');
      const fresh = signedIn ? current(req) : null;
      if (signedIn && (fresh?.id !== req.user.id || fresh.password !== req.user.password || fresh.apple_id !== req.user.apple_id)) fail(401, 'Sign in again to continue.');
      if (purpose === 'link' && !fresh.password && (!fresh.google_id || fresh.session_expires_at - sessionAge < Date.now() - lifetime)) fail(403, 'Sign out and sign in with Google again before connecting Apple.');
      const nonce = token();
      run('DELETE FROM apple_auth_challenges WHERE expires_at<=?', Date.now());
      const state = web ? token() : null;
      run('INSERT INTO apple_auth_challenges(nonce_hash,purpose,user_id,session_hash,security_hash,expires_at,web_state_hash) VALUES (?,?,?,?,?,?,?)', hash(nonce), purpose, fresh?.id ?? null, signedIn ? sessionHash(req) : null, purpose === 'link' ? hash(fresh.password || fresh.google_id) : null, Date.now() + lifetime, state && hash(state));
      res.json(web ? { nonce, url: provider.webAuthorizationUrl({ state, nonce }) } : { nonce });
    };
  }
  function complete(purposes, web = false) {
    return async (req, res) => {
      configured();
      const { nonce, identityToken } = req.body;
      if (!opaque(nonce) || (!web && (typeof identityToken !== 'string' || identityToken.length > 16000))) fail(400, 'Invalid Apple sign-in. Try again.');
      if (web && !provider.webClientId) fail(503, 'Apple web sign-in is temporarily unavailable.');
      const entry = one('SELECT * FROM apple_auth_challenges WHERE nonce_hash=?', hash(nonce));
      if (!entry || !!entry.web_state_hash !== web || !purposes.includes(entry.purpose) || entry.expires_at <= Date.now() || (entry.user_id && (entry.user_id !== req.user?.id || entry.session_hash !== sessionHash(req)))) fail(403, 'Apple sign-in expired. Try again.');
      if (web && !entry.web_result) fail(403, 'Apple did not finish this sign-in. Try again.');
      run('DELETE FROM apple_auth_challenges WHERE nonce_hash=?', hash(nonce));
      const { authorizationCode, firstName, lastName, cancelled } = web ? JSON.parse(entry.web_result) : req.body;
      if (cancelled) return res.json({ cancelled: true });
      if (typeof authorizationCode !== 'string' || !authorizationCode || authorizationCode.length > 4096) fail(400, 'Invalid Apple sign-in. Try again.');
      let payload;
      try {
        payload = web
          ? await provider.authorizeWeb({ authorizationCode, nonce })
          : await provider.authorize({ identityToken, authorizationCode, nonce });
      } catch { fail(401, 'Apple could not verify this sign-in. Try again.'); }
      const tokenClientId = web ? provider.webClientId : null;
      const email = [true, 'true'].includes(payload.email_verified) && typeof payload.email === 'string' && payload.email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email) ? payload.email.toLowerCase() : null;
      const namePart = value => typeof value === 'string' ? value.trim().slice(0, 80) || null : null;
      const result = transaction(() => {
        const linked = one('SELECT * FROM users WHERE apple_id=? AND deleted_at IS NULL', payload.sub);
        const fresh = entry.user_id ? current(req) : null;
        if (entry.user_id && fresh?.id !== entry.user_id) fail(401, 'Sign in again to continue.');
        if (entry.purpose === 'delete') {
          if (linked?.id !== fresh.id) fail(403, 'Choose the Apple account linked to Churp.');
          const proof = token();
          run('INSERT INTO account_deletion_proofs VALUES (?,?,?,?,?)', hash(proof), fresh.id, entry.session_hash, Date.now() + lifetime, Date.now());
          return { deletion_token: proof };
        }
        if (entry.purpose === 'link') {
          if (fresh.apple_id || hash(fresh.password || fresh.google_id || '') !== entry.security_hash) fail(409, 'Account security changed. Try again.');
          if (linked) fail(409, 'That Apple account is already connected to Churp.');
          const address = email || fresh.email || fresh.google_email;
          if (!address) fail(400, 'Apple did not provide a verified email address.');
          run('UPDATE users SET apple_id=?,apple_email=?,apple_refresh_token=?,apple_client_id=? WHERE id=?', payload.sub, address, vault().seal('apple', fresh.id, payload.refreshToken), tokenClientId, fresh.id);
          run('DELETE FROM sessions WHERE token_hash=?', entry.session_hash);
          return { id: fresh.id };
        }
        if (linked) {
          const audience = tokenClientId ?? clientId;
          const secret = vault().seal('apple', linked.id, payload.refreshToken);
          if (audience === (linked.apple_client_id ?? clientId)) {
            run('UPDATE users SET apple_refresh_token=? WHERE id=?', secret, linked.id);
          } else {
            run('INSERT INTO apple_additional_tokens VALUES (?,?,?) ON CONFLICT(user_id,client_id) DO UPDATE SET secret=excluded.secret', linked.id, audience, secret);
          }
          return { id: linked.id };
        }
        if (entry.purpose === 'login') fail(409, 'This Apple account is new to Churp. Choose Create an account, or connect Apple from your existing Account settings.');
        if (!email) fail(400, 'Apple did not provide a verified email address.');
        if (one('SELECT 1 FROM users WHERE deleted_at IS NULL AND (apple_email=? OR google_email=? OR (email=? AND email_verified_at IS NOT NULL))', email, email, email)) fail(409, 'That email is already used. Sign in to your existing account to connect Apple.');
        const id = randomUUID(), first = namePart(firstName), last = namePart(lastName);
        run("INSERT INTO users(id,username,name,first_name,last_name,apple_id,apple_email,apple_refresh_token,apple_client_id,avatar_style) VALUES (?,?,?,?,?,?,?,?,?,'portrait')",
          id, 'a_' + id.replaceAll('-', '').slice(0, 20), first || 'New member', first, last, payload.sub, email, vault().seal('apple', id, payload.refreshToken), tokenClientId);
        return { id };
      });
      if (result.deletion_token) return res.json(result);
      refreshUser(result.id);
      res.json({ user: session(res, result) });
    };
  }
  app.post(webCallbackPath, limited, urlencoded({ extended: false, limit: '16kb', parameterLimit: 8 }), (req, res) => {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
    if (!provider?.webClientId) return res.sendStatus(404);
    const { state, code, error, user } = req.body || {};
    if (!opaque(state)) return res.sendStatus(400);
    const cancelled = error === 'user_cancelled_authorize';
    let name;
    if (typeof user === 'string') {
      try { name = JSON.parse(user)?.name; } catch { /* Apple name is optional. */ }
    }
    const validCode = typeof code === 'string' && code.length > 0 && code.length <= 4096;
    const webResult = JSON.stringify({
      authorizationCode: validCode ? code : null,
      firstName: typeof name?.firstName === 'string' ? name.firstName.slice(0, 80) : null,
      lastName: typeof name?.lastName === 'string' ? name.lastName.slice(0, 80) : null,
      cancelled,
    });
    const updated = run('UPDATE apple_auth_challenges SET web_result=? WHERE web_state_hash=? AND expires_at>? AND web_result IS NULL', webResult, hash(state), Date.now());
    if (!updated.changes) return res.sendStatus(400);
    res.redirect(303, '/?apple_return=1');
  });
  app.post('/api/auth/apple/web/challenge', limited, (req, res) => challenge(req.body.createAccount === true ? 'signup' : 'login', true)(req, res));
  app.post('/api/auth/apple/web', limited, complete(['signup', 'login'], true));
  app.post('/api/me/apple/web/challenge', auth, limited, challenge('link', true));
  app.post('/api/me/apple/web', auth, limited, complete(['link'], true));
  app.post('/api/me/deletion/apple/web/challenge', auth, limited, challenge('delete', true));
  app.post('/api/me/deletion/apple/web', auth, limited, complete(['delete'], true));
  app.post('/api/auth/apple/challenge', limited, (req, res) => challenge(req.body.createAccount === true ? 'signup' : 'login')(req, res));
  app.post('/api/auth/apple', limited, complete(['signup', 'login']));
  app.post('/api/me/apple/challenge', auth, limited, challenge('link'));
  app.post('/api/me/apple', auth, limited, complete(['link']));
  app.post('/api/me/deletion/apple/challenge', auth, limited, challenge('delete'));
  app.post('/api/me/deletion/apple', auth, limited, complete(['delete']));
  return {
    queueRevocation(user) {
      const enqueue = (secret, audience) => run('INSERT INTO apple_revocations(id,secret,next_attempt,client_id,vault_id) VALUES (?,?,?,?,?)', randomUUID(), secret, Date.now(), audience, user.id);
      if (user.apple_refresh_token) enqueue(user.apple_refresh_token, user.apple_client_id ?? null);
      const additional = db.prepare('SELECT client_id,secret FROM apple_additional_tokens WHERE user_id=?').all(user.id);
      for (const entry of additional) enqueue(entry.secret, entry.client_id);
      run('DELETE FROM apple_additional_tokens WHERE user_id=?', user.id);
    },
    flushRevocations,
    close() { closed = true; clearInterval(timer); },
  };
}

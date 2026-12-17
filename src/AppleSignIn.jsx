import React, { useState } from 'react';
import { registerPlugin } from '@capacitor/core';
import { post } from './api';
import { Field, Form } from './components';
import { nativePlatform } from './native/runtime';
import './apple-sign-in.css';

const apple = registerPlugin('ChurpAppleSignIn');
const pendingKey = 'churp-apple-web-sign-in';
const paths = { login: '/auth/apple', signup: '/auth/apple', link: '/me/apple', delete: '/me/deletion/apple' };
let returning;

export function appleAvailable(config) {
  const platform = nativePlatform();
  return platform === 'ios' ? !!config.appleSignInEnabled : platform === 'web' && !!config.appleWebSignInEnabled;
}

export function finishAppleWeb() {
  if (returning) return returning;
  if (nativePlatform() !== 'web') return null;
  const url = new URL(location.href);
  if (!url.searchParams.has('apple_return')) return null;
  url.searchParams.delete('apple_return');
  returning = (async () => {
    let purpose;
    try {
      const pending = JSON.parse(sessionStorage.getItem(pendingKey));
      sessionStorage.removeItem(pendingKey);
      purpose = pending?.purpose;
      if (!Object.hasOwn(paths, purpose) || typeof pending.nonce !== 'string') throw new Error('Apple sign-in expired. Start again in this tab.');
      const result = await post(paths[purpose] + '/web', { nonce: pending.nonce });
      if (result.cancelled && purpose === 'signup') url.searchParams.set('signup', '1');
      return { ...result, purpose };
    } catch (error) {
      if (purpose === 'signup') url.searchParams.set('signup', '1');
      return { purpose, error: error.message };
    } finally {
      history.replaceState(history.state, '', url);
    }
  })().finally(() => { returning = undefined; });
  return returning;
}

async function authorize(purpose, fields = {}) {
  const path = paths[purpose];
  const request = { ...fields, createAccount: purpose === 'signup' };
  if (nativePlatform() === 'web') {
    const { nonce, url } = await post(path + '/web/challenge', request);
    sessionStorage.setItem(pendingKey, JSON.stringify({ nonce, purpose }));
    location.assign(url);
    return null;
  }
  const { nonce } = await post(path + '/challenge', request);
  const result = await apple.authorize({ nonce });
  if (result.cancelled) return null;
  return post(path, { ...result, nonce });
}

export function AppleSignIn({ purpose, onResult }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = purpose === 'signup' ? 'Sign up with Apple' : purpose === 'delete' ? 'Confirm with Apple' : 'Sign in with Apple';
  async function start() {
    setError('');
    setBusy(true);
    try {
      const result = await authorize(purpose);
      if (result) onResult(result);
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }
  return <div className="apple-sign-in">
    <button className="apple-sign-in-button" type="button" disabled={busy} onClick={start}>
      <svg className="apple-sign-in-mark" aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="currentColor">
        <path d="M17.1 12.3c0-2 1.7-3 1.8-3.1-1-1.5-2.6-1.7-3.1-1.7-1.3-.1-2.5.8-3.2.8-.7 0-1.7-.8-2.8-.7-1.4 0-2.7.8-3.4 2-1.5 2.5-.4 6.2 1 8.3.7 1 1.5 2.1 2.6 2 1.1 0 1.5-.7 2.8-.7s1.7.7 2.8.7c1.2 0 1.9-1 2.5-2 .8-1.1 1.1-2.3 1.2-2.3-.1 0-2.2-.8-2.2-3.3ZM15 6.1c.6-.8 1-1.8.9-2.9-.9 0-2 .6-2.7 1.4-.6.7-1.1 1.7-1 2.7 1 .1 2.1-.5 2.8-1.2Z"/>
      </svg>{busy ? 'Working…' : label}
    </button>
    {error && <p role="alert" className="error-banner">{error}</p>}
  </div>;
}

export function AppleAccountSettings({ user, config, onAccountUpdate }) {
  if (user.has_apple) return <section className="settings-section"><h4>Sign in with Apple</h4><p className="small-text muted">Apple is connected to your Churp account.</p></section>;
  if (!appleAvailable(config)) return null;
  return <section className="settings-section"><h4>Sign in with Apple</h4>
    <Form submit="Connect Apple" onSubmit={async form=>{
      const result = await authorize('link', Object.fromEntries(form));
      if (result) onAccountUpdate(result.user);
    }}>
      {user.has_password
        ? <Field label="Current password" name="currentPassword" type="password" autoComplete="current-password" maxLength={128} required/>
        : <p className="small-text muted">Sign in with Google shortly before connecting Apple.</p>}
    </Form>
  </section>;
}

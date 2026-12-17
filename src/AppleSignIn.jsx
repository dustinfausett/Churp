import React, { useState } from 'react';
import { registerPlugin } from '@capacitor/core';
import { post } from './api';
import { Field, Form } from './components';
import { nativePlatform } from './native/runtime';
import './apple-sign-in.css';

const apple = registerPlugin('ChurpAppleSignIn');
export const appleAvailable = config => nativePlatform() === 'ios' && !!config.appleSignInEnabled;

async function authorize(purpose, fields = {}) {
  const path = purpose === 'link' ? '/me/apple' : purpose === 'delete' ? '/me/deletion/apple' : '/auth/apple';
  const { nonce } = await post(path + '/challenge', { ...fields, createAccount: purpose === 'signup' });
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
      <span className="apple-sign-in-mark" aria-hidden="true">{'\uF8FF'}</span>{busy ? 'Working…' : label}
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

import React from 'react';
import {patch} from './api';
import {Field,Form,Logo} from './components';
import './account-security.css';

export function needsAccountSetup(user){
  return !user?.first_name?.trim()||!user?.last_name?.trim()||!user.account_email_present;
}

export default function AccountNameSetup({user,onSaved,onLogout}){
  const firstMissing=!user.first_name?.trim(),lastMissing=!user.last_name?.trim(),emailMissing=!user.account_email_present;
  return <main className="account-link-page"><section className="account-link-panel">
    <Logo/>
    <h1>{!firstMissing&&!lastMissing?'Add your email address':'Complete your account'}</h1>
    {emailMissing&&<p className="muted">You can use your verified email to recover your account.</p>}
    <Form submit="Save and continue" onSubmit={async form=>{
      const result=await patch('/me/account-setup',{first_name:form.get('first_name'),last_name:form.get('last_name'),email:form.get('email')});
      onSaved(result.user,result.emailNotice);
    }}>
      {firstMissing&&<Field label="First Name" name="first_name" autoComplete="given-name" required maxLength={80}/>}
      {lastMissing&&<Field label="Last Name" name="last_name" autoComplete="family-name" required maxLength={80}/>}
      {emailMissing&&<Field label="Email address" name="email" type="email" autoComplete="email" required maxLength={254}/>}
    </Form>
    <button type="button" className="text-button" onClick={onLogout}>Sign out</button>
  </section></main>;
}

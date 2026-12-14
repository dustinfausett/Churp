import React from 'react';
import {patch} from './api';
import {Field,Form,Logo} from './components';
import './account-security.css';

export function needsAccountName(user){
  return !user?.first_name?.trim()||!user?.last_name?.trim();
}

export default function AccountNameSetup({user,onSaved,onLogout}){
  return <main className="account-link-page"><section className="account-link-panel">
    <Logo/>
    <h1>Add your first and last name</h1>
    <p className="muted">Both names are required to continue. You can choose what people see in Profile &amp; avatar.</p>
    <Form submit="Save and continue" onSubmit={async form=>{
      const result=await patch('/me/account-name',{first_name:form.get('first_name'),last_name:form.get('last_name')});
      onSaved(result.user);
    }}>
      <Field label="First Name" name="first_name" defaultValue={user.first_name||''} autoComplete="given-name" required maxLength={80}/>
      <Field label="Last Name" name="last_name" defaultValue={user.last_name||''} autoComplete="family-name" required maxLength={80}/>
    </Form>
    <button type="button" className="text-button" onClick={onLogout}>Sign out</button>
  </section></main>;
}

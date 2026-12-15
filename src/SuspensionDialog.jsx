import React,{useEffect,useState} from 'react';
import {api,post} from './api';
import {Field,Form,Modal} from './components';

const when=value=>value?new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Denver'}).format(value)+' MT':'Indefinite';

export default function SuspensionDialog({user,reportId,onClose,onSaved}){
 const [state,setState]=useState(null),[error,setError]=useState(''),[duration,setDuration]=useState('30_days');
 const path=`/admin/users/${encodeURIComponent(user.id)}/suspension`;
 useEffect(()=>{
  let active=true;
  api(path).then(data=>{if(active)setState(data);}).catch(err=>{if(active)setError(err.message);});
  return()=>{active=false;};
 },[path]);
 return <Modal title="Account suspension" subtitle={`${user.name} (@${user.username})`} onClose={onClose}>
  {error?<p role="alert">{error}</p>:!state?<p role="status">Loading suspension details…</p>:<>
   {state.current?<section><h3>Currently suspended</h3><p>Ends {when(state.current.until_at)}</p>
    <p>{state.current.message}</p>
    <Form submit="Lift suspension" onSubmit={async()=>{
     await post(path+'/lift',{suspensionId:state.current.id});onSaved('Suspension lifted.');
    }}/></section>:<>
    <p>Suspension signs the user out. They’ll see your message and the end date when they try to sign in.</p>
    <Form submit="Suspend account" onSubmit={async fields=>{
     await post(path,{reason:fields.get('reason'),message:fields.get('message'),duration,endDate:fields.get('endDate'),reportId});
     onSaved('Account suspended.');
    }}>
     <Field label="Internal reason"><textarea name="reason" rows={3} required maxLength={2000}/></Field>
     <Field label="Message to the user"><textarea name="message" rows={3} required maxLength={2000}/></Field>
     <Field label="Duration"><select value={duration} onChange={event=>setDuration(event.target.value)}>
      <option value="7_days">7 days</option><option value="30_days">30 days</option><option value="90_days">3 months (90 days)</option>
      <option value="180_days">6 months (180 days)</option><option value="indefinite">Indefinite</option><option value="custom">Custom end date</option>
     </select></Field>
     {duration==='custom'&&<Field label="End date (midnight Mountain Time)" type="date" name="endDate" required/>}
    </Form></>}
   {!!state.history.length&&<details className="safety-suspension-history"><summary>Suspension history</summary><ul>
    {state.history.map(entry=><li key={entry.id}>
     <strong>{when(entry.created_at)} · {entry.admin_name||'Former admin'}</strong>
     <p>{entry.reason}</p><small>{entry.lifted_at?`Lifted ${when(entry.lifted_at)} · ${entry.lifted_by_name||'Former admin'}`:`End date: ${when(entry.until_at)}`}</small>
    </li>)}
   </ul></details>}
  </>}
 </Modal>;
}

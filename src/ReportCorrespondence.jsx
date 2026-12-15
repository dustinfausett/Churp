import React,{useEffect,useState} from 'react';
import {api,post} from './api';
import {Field,Form,formatTime} from './components';
import {reportReasons} from '../shared/reports';
import './reporting.css';

const statuses={open:'Open',in_review:'In review',resolved:'Resolved',dismissed:'Dismissed'};
const reasonNames=Object.fromEntries(reportReasons.map(reason=>[reason.id,reason.label]));

export function ReportLabel({status,reason}){
 const kind=status?'status':'reason',value=status||reason;
 const names=status?statuses:reasonNames;
 return <span className={`report-tag report-tag-${kind}-${Object.hasOwn(names,value)?value:'other'}`}>{names[value]||value}</span>;
}

export function ReportCorrespondence({id,reviewer=false}){
 const [data,setData]=useState(null),[error,setError]=useState(''),[draft,setDraft]=useState('');
 const path=`/reports/${encodeURIComponent(id)}/correspondence`;
 useEffect(()=>{
  let active=true;
  api(path).then(result=>{if(active)setData(result);}).catch(err=>{if(active)setError(err.message);});
  return()=>{active=false;};
 },[path]);
 async function earlier(){
  try{
   const result=await api(`${path}?offset=${data.nextOffset}`);
   setData(previous=>({more:result.more,nextOffset:result.nextOffset,
    messages:[...result.messages.filter(row=>!previous.messages.some(item=>item.id===row.id)),...previous.messages]}));
  }catch(err){setError(err.message);}
 }
 return <div className="report-correspondence">
  {error&&<p role="alert" className="error-banner">{error}</p>}
  {data?.more&&<button type="button" className="text-button" onClick={earlier}>Load earlier messages</button>}
  {!data&&!error&&<p role="status">Loading correspondence…</p>}
  {data?.messages.map(message=><article key={message.id}>
   <strong>{message.role==='reviewer'?'Churp Safety':reviewer?'Reporter':'You'}</strong>
   <small> · {formatTime(message.at)}</small><p>{message.body}</p>
  </article>)}
  {data?.messages.length===0&&<p>No messages yet.</p>}
  {data&&<Form submit={reviewer?'Send to reporter':'Send to reviewers'} onSubmit={async fields=>{
   const result=await post(path,{body:fields.get('message'),asReviewer:reviewer});
   setData(previous=>({...previous,messages:[...previous.messages,result.message]}));
  }}>
   <Field label={reviewer?'Message to reporter':'Message to reviewers'}><textarea name="message" rows={4} value={draft} onChange={event=>setDraft(event.target.value)} required maxLength={4000}/></Field>
  </Form>}
 </div>;
}

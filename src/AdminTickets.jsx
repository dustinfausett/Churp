import React,{useEffect,useState} from 'react';
import {api,patch,post} from './api';
import {Field,Form,Modal} from './components';
import {SupportImage,imageAccept,supportPayload,supportStatusLabel} from './SupportConversation';

const statuses=['needs_reply','waiting_on_user'];
const dayMs=86400000;
const dateFormat=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Denver'});
const formatDate=value=>value?dateFormat.format(value):'—';
const columns=[
  ['number','Ticket #'],['subject','Subject'],['userName','User'],['treeName','Tree'],['status','Status'],
  ['assignee','Assigned to'],['updated_at','Last activity'],['created_at','Opened'],
];

function TicketDetail({id,onBack}){
  const [data,setData]=useState(null),[fields,setFields]=useState(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [loading,setLoading]=useState(true),[noteMode,setNoteMode]=useState(false),[revision,setRevision]=useState(0);
  const [text,setText]=useState(''),[file,setFile]=useState(null),[closeOpen,setCloseOpen]=useState(false);
  const path=`/admin/tickets/${encodeURIComponent(id)}`;
  useEffect(()=>{
    let active=true;setLoading(true);setError('');
    api(path).then(result=>{
      if(!active)return;
      const d=result.details;
      setData(result);setFields({subject:d.subject,category:d.category,assignedTo:d.assigned_to,version:d.version});
    }).catch(err=>{if(active)setError(err.message);}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[path,revision]);
  const refresh=()=>setRevision(value=>value+1);
  const closed=data?.details.status==='closed';
  function change(key,value){setFields(previous=>({...previous,[key]:value}));}
  async function earlier(){
    try{
      const result=await api(`${path}?before=${data.messages[0].id}`);
      setData(previous=>({...previous,more:result.more,messages:[...result.messages.filter(row=>!previous.messages.some(m=>m.id===row.id)),...previous.messages]}));
    }catch(err){setError(err.message);}
  }
  return <>
    <header className="admin-header"><button className="admin-archive-button" type="button" onClick={onBack}>Back to Tickets</button>
      <h1>{data?`#${data.details.number} ${data.details.subject}`:'Support ticket'}</h1>
      <button type="button" className="admin-refresh" onClick={refresh} disabled={loading}>Refresh ticket</button>
    </header>
    {error&&<p className="admin-warning" role="alert">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {loading&&!data&&<p role="status">Loading ticket…</p>}
    {data&&fields&&<div className="admin-ticket-layout">
      <section className="admin-panel">
        <h2>Conversation</h2>
        <p><a href={`/admin/users?user=${encodeURIComponent(data.details.user_id)}`}>{data.details.userName} (@{data.details.username})</a>
          {data.details.treeName&&<> · {data.details.treeName}</>}</p>
        {data.more&&<button type="button" className="text-button" onClick={earlier}>Load earlier messages</button>}
        <div className="admin-owner-history">
          {data.messages.map(message=><div key={message.id}><strong>{message.sender==='support'?'Churp Support':data.details.userName}</strong>
            <small> · {formatDate(message.at)}</small>{message.body&&<p>{message.body}</p>}{message.imageId&&<SupportImage id={message.imageId} admin/>}</div>)}
          {!data.messages.length&&<p>No messages yet.</p>}
        </div>
        {closed?<p className="admin-note">This ticket is closed. A reply from the user will reopen it.</p>:<>
        <div className="admin-segments" role="group" aria-label="Response type">
          <button type="button" aria-pressed={!noteMode} onClick={()=>{setNoteMode(false);setText('');setFile(null);}}>Reply to user</button>
          <button type="button" aria-pressed={noteMode} onClick={()=>{setNoteMode(true);setText('');setFile(null);}}>Internal note</button>
        </div>
        <Form key={noteMode?'note':'reply'} submit={noteMode?'Save internal note':'Send reply'} onSubmit={async()=>{
          await post(`${path}/${noteMode?'notes':'replies'}`,supportPayload({body:text},noteMode?null:file));
          setText('');setFile(null);setNotice(noteMode?'Internal note saved.':'Reply sent.');refresh();
        }}>
          <Field label={noteMode?'Internal note':'Reply to user'}><textarea value={text} onChange={event=>setText(event.target.value)}
            rows={4} required={noteMode||!file} maxLength={4000}/></Field>
          {!noteMode&&<Field label="Image or screenshot (optional)" type="file" accept={imageAccept}
            onChange={event=>setFile(event.target.files?.[0]??null)} key={revision} hint="PNG, JPEG, WebP, or GIF up to 5 MB."/>}
        </Form></>}
        {!!data.notes.length&&<><h3>Internal notes</h3><div className="admin-owner-history">
          {data.notes.map(note=><div key={note.id}><strong>{note.agent||'Former admin'}</strong><small> · {formatDate(note.at)}</small><p>{note.body}</p></div>)}
        </div></>}
      </section>
      <div className="admin-stack">
        <section className="admin-panel">
          <h2>Ticket details</h2>
          <Form submit="Save ticket" footer={!closed&&<button type="button" className="button secondary admin-close-ticket"
            disabled={loading} onClick={()=>setCloseOpen(true)}>Close ticket</button>} onSubmit={async()=>{
            await patch(path,fields);setNotice('Ticket updated.');refresh();
          }}>
            <Field name="subject" label="Subject" value={fields.subject} onChange={event=>change('subject',event.target.value)} required maxLength={120}/>
            <p className="admin-note">Status <strong>{supportStatusLabel(data.details.status)}</strong></p>
            <Field label="Category"><select value={fields.category} onChange={event=>change('category',event.target.value)}>
              {data.categories.map(category=><option key={category}>{category}</option>)}
            </select></Field>
            <Field label="Assigned to"><select value={fields.assignedTo??''} onChange={event=>change('assignedTo',event.target.value||null)}>
              <option value="">Unassigned</option>
              {fields.assignedTo&&!data.agents.some(agent=>agent.id===fields.assignedTo)&&<option value={fields.assignedTo}>Former admin</option>}
              {data.agents.map(agent=><option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </select></Field>
          </Form>
        </section>
        <section className="admin-panel">
          <h2>Activity</h2>
          <ul className="admin-ticket-events">{data.events.map(event=><li key={event.id}>
            <strong>{event.action}</strong><small>{event.actor||'Churp'} · {formatDate(event.at)}</small>
          </li>)}</ul>
          {!data.events.length&&<p>No recorded activity.</p>}
        </section>
      </div>
    </div>}
    {closeOpen&&<Modal title="Close ticket?" onClose={()=>setCloseOpen(false)}>
      <p>The ticket will move to Archived tickets. If the user replies, it will reopen as Needs Reply.</p>
      <Form submit="Close ticket" footer={<button type="button" className="button secondary" onClick={()=>setCloseOpen(false)}>Cancel</button>}
        onSubmit={async()=>{await post(`${path}/close`,{version:fields.version});setCloseOpen(false);onBack();}}/>
    </Modal>}
  </>;
}

export default function AdminTickets(){
  const [archived,setArchived]=useState(false);
  const [status,setStatus]=useState(''),[assignee,setAssignee]=useState(''),[q,setQ]=useState('');
  const [sort,setSort]=useState({sort:'updated_at',direction:'desc'}),[page,setPage]=useState(1);
  const [data,setData]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[selected,setSelected]=useState(null),[revision,setRevision]=useState(0);
  const query=new URLSearchParams({status,assignee,q,page,view:archived?'archived':'active',...sort}).toString();
  useEffect(()=>{
    if(selected)return;
    let active=true;setLoading(true);setError('');
    const timer=setTimeout(()=>api(`/admin/tickets?${query}`).then(result=>{if(active)setData(result);})
      .catch(err=>{if(active){setError(err.message);setData(null);}}).finally(()=>{if(active)setLoading(false);}),200);
    return()=>{active=false;clearTimeout(timer);};
  },[query,selected,revision]);
  if(selected)return <TicketDetail key={selected} id={selected} onBack={()=>setSelected(null)}/>;
  const pages=data?Math.max(1,Math.ceil(data.total/data.size)):1;
  function by(column){
    setPage(1);setSort(previous=>({sort:column,direction:previous.sort===column&&previous.direction==='asc'?'desc':'asc'}));
  }
  function switchView(value){setArchived(value);setPage(1);setData(null);setLoading(true);}
  const now=Date.now();
  const age=row=>(now-row.created_at)/dayMs;
  function cell(row,key){
    if(key==='number'){
      const color=archived?'':age(row)>4?' admin-ticket-number-overdue':row.status==='needs_reply'?' admin-ticket-number-reply':'';
      return <button type="button" className={`text-button admin-ticket-number${color}`} onClick={()=>setSelected(row.id)}>#{row.number}</button>;
    }
    if(key==='subject')return <button type="button" className="text-button" onClick={()=>setSelected(row.id)}>{row.subject}</button>;
    if(key==='userName')return <a href={`/admin/users?user=${encodeURIComponent(row.user_id)}`}>{row.userName}</a>;
    if(key==='status')return supportStatusLabel(row.status);
    if(key==='created_at'||key==='updated_at')return formatDate(row[key]);
    return row[key]||(key==='assignee'?'Unassigned':'—');
  }
  return <>
    <header className="admin-header"><h1>{archived?'Archived tickets':'Tickets'}</h1>
      {archived&&<button type="button" className="admin-archive-button" onClick={()=>switchView(false)}>Back to Tickets</button>}<button type="button" className="admin-refresh" onClick={()=>setRevision(value=>value+1)}>Refresh tickets</button></header>
    <section className="admin-panel admin-user-directory" aria-label="Support ticket queue" aria-busy={loading}>
      <div className="admin-ticket-tools">
        <strong role="status">{loading?'Loading tickets…':data?`${data.total} matching ${data.total===1?'ticket':'tickets'}`:''}</strong>
        <div className="admin-ticket-filters">
          <input type="search" aria-label="Search tickets" placeholder="Ticket #, subject, user, or Tree" value={q} onChange={event=>{setPage(1);setQ(event.target.value);}}/>
        {!archived&&<select aria-label="Filter by ticket status" value={status} onChange={event=>{setPage(1);setStatus(event.target.value);}}>
          <option value="">All active statuses</option>
          {statuses.map(value=><option key={value} value={value}>{supportStatusLabel(value)}</option>)}
        </select>}
        <select aria-label="Filter by assignee" value={assignee} onChange={event=>{setPage(1);setAssignee(event.target.value);}}>
          <option value="">All assignments</option><option value="unassigned">Unassigned</option><option value="mine">Assigned to me</option>
        </select>
        </div>
      </div>
      {error&&<p className="admin-warning" role="alert">{error}</p>}
      <div className="admin-table-scroll"><table className="admin-users-table">
        <thead><tr>{columns.map(([key,label])=><th key={key} scope="col" aria-sort={sort.sort===key?(sort.direction==='asc'?'ascending':'descending'):undefined}>
          <button type="button" onClick={()=>by(key)}>{label}{sort.sort===key?(sort.direction==='asc'?' ↑':' ↓'):''}</button>
        </th>)}</tr></thead>
        <tbody>{data?.rows.map(row=><tr key={row.id} className={!archived&&age(row)>7?'admin-ticket-row-overdue':undefined}>{columns.map(([key])=><td key={key}>{cell(row,key)}</td>)}</tr>)}
          {!loading&&data?.total===0&&<tr><td colSpan={columns.length}>No tickets match these filters.</td></tr>}
        </tbody>
      </table></div>
      {data&&pages>1&&<div className="admin-users-tools admin-users-pages">
        <button type="button" disabled={loading||data.page<=1} onClick={()=>setPage(data.page-1)}>Previous</button>
        <span>Page {data.page} of {pages}</span>
        <button type="button" disabled={loading||data.page>=pages} onClick={()=>setPage(data.page+1)}>Next</button>
      </div>}
    </section>
    {!archived&&<div><button type="button" className="admin-archive-button" onClick={()=>switchView(true)}>Archived tickets</button></div>}
  </>;
}

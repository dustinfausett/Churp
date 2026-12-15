import React,{useEffect,useState} from 'react';
import {api,patch} from './api';
import {Field,Form,Modal,formatTime} from './components';
import AdminRowOptions from './AdminRowOptions';
import SuspensionDialog from './SuspensionDialog';
import {ReportCorrespondence,ReportLabel} from './ReportCorrespondence';
import {reportReasons,reportStatuses,reportMessageText} from '../shared/reports';

const names={open:'Open',in_review:'In review',resolved:'Resolved',dismissed:'Dismissed'};
const reportNumber=id=>id.slice(0,8);
function duration(value){
 if(value==null)return '—';
 const hours=Math.floor(Math.max(0,value)/3600000);
 if(hours>=24)return `${Math.floor(hours/24)} d ${hours%24} h`;
 return hours?`${hours} h`:`${Math.floor(Math.max(0,value)/60000)} min`;
}

function ReportTable({rows,onSelect,selected}){
 return <div className="admin-table-scroll"><table className="admin-users-table">
  <thead><tr><th scope="col">Report</th><th scope="col">Tree or channel</th><th scope="col">Status</th><th scope="col">Reported</th></tr></thead>
  <tbody>{rows.map(row=><tr key={row.id} className={selected===row.id?'admin-report-selected':undefined}>
   <td><button type="button" className="text-button" aria-label={`Open report ${reportNumber(row.id)}`} onClick={()=>onSelect(row.id)}>
    <span>#{reportNumber(row.id)}</span> <ReportLabel reason={row.reason}/>
   </button></td>
   <td>{row.tree||(row.channel==='private'?'Private message':'Nest')}</td>
   <td><ReportLabel status={row.status}/></td><td>{formatTime(row.created_at)}</td>
  </tr>)}
  {!rows.length&&<tr><td colSpan={4}>No reports found.</td></tr>}</tbody>
 </table></div>;
}

function PreviousReports({report,onSelect,onClose}){
 const [data,setData]=useState(null),[error,setError]=useState('');
 const path=`/reports/${encodeURIComponent(report.id)}/previous`;
 useEffect(()=>{
  let active=true;
  api(path).then(result=>{if(active)setData(result);}).catch(err=>{if(active)setError(err.message);});
  return()=>{active=false;};
 },[path]);
 async function more(){
  try{
   const result=await api(`${path}?offset=${data.nextOffset}`);
   setData(previous=>({...result,rows:[...previous.rows,...result.rows.filter(row=>!previous.rows.some(item=>item.id===row.id))]}));
  }catch(err){setError(err.message);}
 }
 return <Modal title={`Previous reports for ${report.sender}`} wide onClose={onClose}>
  {error&&<p role="alert">{error}</p>}
  {!data&&!error&&<p role="status">Loading reports…</p>}
  {data&&<>
   <p>{data.total} previous {data.total===1?'report':'reports'}. Dismissed reports are shown for context and excluded from the account total.</p>
   <ReportTable rows={data.rows} onSelect={id=>{onClose();onSelect(id);}}/>
   {data.more&&<button type="button" className="button secondary" onClick={more}>Load more</button>}
  </>}
 </Modal>;
}

function ReportDetail({id,onSelect,onSaved}){
 const [report,setReport]=useState(null),[error,setError]=useState(''),[mode,setMode]=useState('note');
 const [status,setStatus]=useState(''),[action,setAction]=useState('none'),[modal,setModal]=useState(null),[menu,setMenu]=useState(false);
 const [revision,setRevision]=useState(0),[notice,setNotice]=useState('');
 const path=`/reports/${encodeURIComponent(id)}`;
 useEffect(()=>{
  let active=true;
  api(path).then(result=>{if(active){
   setReport(result.report);setStatus(result.report.archived_at?'':result.report.status);
  }}).catch(err=>{if(active)setError(err.message);});
  return()=>{active=false;};
 },[path,revision]);
 if(error)return <section className="admin-panel"><p role="alert">{error}</p></section>;
 if(!report)return <section className="admin-panel"><p role="status">Loading report…</p></section>;
 const count=Object.values(report.sender_counts??{}).reduce((a,b)=>a+b,0),sender=report.sender_account;
 function accountLink(account,fallback){
  return account&&!account.deleted_at?<a href={`/admin/users?user=${encodeURIComponent(account.id)}`}>{account.name} (@{account.username})</a>:fallback||'Unavailable';
 }
 return <section className="admin-panel admin-report-detail">
  <header><h2>Report #{reportNumber(id)}</h2><ReportLabel status={report.status}/></header>
  <dl className="admin-metrics">
   <div><dt>Location</dt><dd>{report.tree_name?[report.tree_name,report.location].filter(Boolean).join(' · '):report.channel==='private'?'Private conversation':report.location||'Nest'}</dd></div>
   <div><dt>Reported by</dt><dd>{accountLink(report.reporter_account,report.reporter)}</dd></div>
   <div><dt>Reported sender</dt><dd>{accountLink(sender,report.sender)}{' '}
    <AdminRowOptions name={report.sender||'reported sender'} triggerLabel="⋯" open={menu} onToggle={()=>setMenu(value=>!value)} onClose={()=>setMenu(false)}>
     {sender&&!sender.deleted_at&&<button type="button" onClick={()=>{setMenu(false);setModal('suspension');}}>Suspend account</button>}
     <button type="button" onClick={()=>{setMenu(false);setModal('previous');}}>Show previous reports</button>
    </AdminRowOptions></dd></div>
   <div><dt>Reports against account</dt><dd>{count} · {report.sender_counts?.open??0} open, {report.sender_counts?.in_review??0} in review, {report.sender_counts?.resolved??0} resolved</dd></div>
  </dl>
  <h3>Reported message</h3>
  <pre className="report-evidence">{reportMessageText(report.body,report.content_type)||'No message text was shared.'}</pre>
  {report.details&&<><h3>Reporter’s details</h3><p className="report-details">{report.details}</p></>}
  <div className="admin-segments" role="group" aria-label="Report response">
   <button type="button" aria-pressed={mode==='note'} onClick={()=>setMode('note')}>Internal note</button>
   <button type="button" aria-pressed={mode==='reporter'} onClick={()=>setMode('reporter')}>Message reporter</button>
  </div>
  {notice&&<p role="status">{notice}</p>}
  {mode==='reporter'?<ReportCorrespondence key={id} id={id} reviewer/>:
   <Form key={`${id}:${report.version}`} submit="Save review" onSubmit={async fields=>{
    await patch(path,{status,note:fields.get('note')||'',action,expected_version:report.version});
    setNotice('Review saved.');setAction('none');setRevision(value=>value+1);onSaved();
   }}>
    <Field label="Internal review note"><textarea name="note" defaultValue={report.review_note||''} maxLength={2000} rows={4}/></Field>
    <Field label="Report status"><select value={status} required onChange={event=>{
     setStatus(event.target.value);if(event.target.value!=='resolved')setAction('none');
    }}>
     {report.archived_at&&<option value="" disabled>Choose a status to reopen</option>}
     {(report.archived_at?['open','in_review']:reportStatuses).map(value=><option key={value} value={value}>{names[value]}</option>)}
    </select></Field>
    {!report.archived_at&&<Field label="Review action"><select value={action} onChange={event=>{
     setAction(event.target.value);if(event.target.value==='remove_message')setStatus('resolved');
    }}><option value="none">Keep message</option><option value="remove_message">Remove reported message</option></select></Field>}
    {action==='remove_message'&&<label className="report-consent"><input type="checkbox" required/>Remove this message from participants.</label>}
   </Form>}
  {modal==='previous'&&<PreviousReports report={report} onSelect={onSelect} onClose={()=>setModal(null)}/>}
  {modal==='suspension'&&sender&&<SuspensionDialog user={sender} reportId={id} onClose={()=>setModal(null)}
    onSaved={message=>{setNotice(message);setModal(null);}}/>}
 </section>;
}

export default function AdminSafety(){
 const [mode,setMode]=useState('active'),[data,setData]=useState(null),[selection,setSelection]=useState(null);
 const [status,setStatus]=useState(''),[reason,setReason]=useState(''),[tree,setTree]=useState(''),[q,setQ]=useState('');
 const [revision,setRevision]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const query=new URLSearchParams({view:mode,status,reason,tree,q}).toString();
 function refresh(){setRevision(value=>value+1);}
 useEffect(()=>{
  let active=true;setLoading(true);setError('');
  const timer=setTimeout(()=>api(`/admin/safety?${query}`).then(result=>{if(active)setData(result);})
   .catch(err=>{if(active){setError(err.message);setData(null);}}).finally(()=>{if(active)setLoading(false);}),200);
  return()=>{active=false;clearTimeout(timer);};
 },[query,revision]);
 async function more(){
  try{
   const result=await api(`/admin/safety?${query}&offset=${data.nextOffset}`);
   setData(previous=>({...result,rows:[...previous.rows,...result.rows.filter(row=>!previous.rows.some(item=>item.id===row.id))]}));
  }catch(err){setError(err.message);}
 }
 const counts=data?.counts;
 return <>
  <header className="admin-header"><h1>Safety &amp; Moderation</h1>
   <button className="admin-refresh" type="button" onClick={refresh}>Refresh reports</button>
  </header>
  <div className="admin-safety-cards">
   {[
    ['Open reports',counts?.open],['In review',counts?.inReview],
    ['Oldest open report',counts?.oldestOpen==null?'—':duration(Date.now()-counts.oldestOpen)],
    ['Median time to resolve',duration(counts?.medianResolution)],
   ].map(([name,value])=><section className="admin-panel" key={name}><h2>{name}</h2><strong className="admin-count">{value??'—'}</strong></section>)}
  </div>
  <div className="admin-safety-layout">
   <div className="admin-stack">
    <section className="admin-panel" aria-busy={loading}>
     <header><h2>Review queue</h2><span role="status">{loading?'Loading…':data?`${data.total} matching reports`:''}</span></header>
     <div className="admin-segments" role="group" aria-label="Report queue">
      {['active','archived'].map(value=><button type="button" key={value} aria-pressed={mode===value}
       onClick={()=>{setMode(value);setStatus('');setSelection(null);setData(null);}}>{value==='active'?'Active':'Archived'}</button>)}
     </div>
     <div className="admin-ticket-filters admin-safety-filters">
      <input type="search" value={q} onChange={event=>setQ(event.target.value)} aria-label="Search reports" placeholder="Search reports"/>
      <select aria-label="Filter by Tree" value={tree} onChange={event=>setTree(event.target.value)}><option value="">All Trees</option>
       {data?.trees.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <select aria-label="Filter by reason" value={reason} onChange={event=>setReason(event.target.value)}><option value="">All reasons</option>
       {reportReasons.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      <select aria-label="Filter by status" value={status} onChange={event=>setStatus(event.target.value)}><option value="">All statuses</option>
       {(mode==='archived'?['resolved','dismissed']:reportStatuses).map(value=><option key={value} value={value}>{names[value]}</option>)}
      </select>
     </div>
     {error&&<p role="alert">{error}</p>}
     {data&&<ReportTable rows={data.rows} selected={selection} onSelect={setSelection}/>}
     {data?.more&&<button className="button secondary" type="button" onClick={more}>Load more reports</button>}
    </section>
    <section className="admin-panel"><h2>Linked-parent safeguards</h2>
     <dl className="admin-metrics"><div><dt>First messages awaiting parent review</dt><dd>{counts?.pendingParentReview??'—'}</dd></div></dl>
    </section>
   </div>
   {selection?<ReportDetail key={selection} id={selection} onSelect={setSelection} onSaved={refresh}/>:
    <section className="admin-panel"><p>Select a report to review its evidence and activity.</p></section>}
  </div>
 </>;
}

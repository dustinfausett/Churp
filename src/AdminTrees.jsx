import {SupportImage} from './SupportConversation';
import React,{useEffect,useState} from 'react';
import {api,post} from './api';
import {Modal} from './components';
import AdminRowOptions from './AdminRowOptions';

const periods=['day','week','month','year'];
const columns=[
  ['name','Tree name','Search'],['ownerFirst','First Name','Search'],['ownerLast','Last Name','Search'],['created','Created','Date or range'],
  ['members','Members','Count or range'],['active','Active members','Count or range'],
  ['participation','Participation','Percent or range'],['messages','Messages sent','Count or range'],
  ['lastActivity','Last activity','Date or range'],['branches','Branches','Count or range'],['nests','Nests','Count or range'],
  ['activeNests','Active Nests','Count or range'],
];
const number=new Intl.NumberFormat('en-US');
const date=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeZone:'America/Denver'});
function ownerName(tree){return [tree.ownerFirst,tree.ownerLast].filter(Boolean).join(' ')||(tree.ownerUsername?`@${tree.ownerUsername}`:'—');}
function label(value){return value[0].toUpperCase()+value.slice(1);}
function value(row,key){
  const item=row[key];
  if(item==null)return '—';
  if(key==='participation')return number.format(item)+'%';
  return typeof item==='number'?number.format(item):item;
}
function Period({value,onChange}){
  return <label className="admin-period">Period <select value={value} onChange={event=>onChange(event.target.value)}>
    {periods.map(period=><option key={period} value={period}>{label(period)}</option>)}
  </select></label>;
}

function TreeStatistics({tree,initialPeriod,onClose,Chart}){
  const [period,setPeriod]=useState(initialPeriod),[data,setData]=useState(null),[error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    setData(null);setError('');
    api(`/admin/trees/${encodeURIComponent(tree.id)}/statistics?period=${period}`).then(result=>{
      if(active)setData(result);
    }).catch(err=>{if(active)setError(err.message);});
    return()=>{active=false;};
  },[tree.id,period]);
  return <Modal title={tree.name+' statistics'} onClose={onClose} wide backdropClass="admin-tree-modal">
    <Period value={period} onChange={setPeriod}/>
    {error?<p role="alert">{error}</p>:!data?<p role="status">Loading statistics…</p>:<>
      <dl className="admin-tree-details">
        <div><dt>Owner</dt><dd>{ownerName(data.tree)}</dd></div>
        <div><dt>Created</dt><dd>{data.tree.createdAt?date.format(data.tree.createdAt):'Date unavailable'}</dd></div>
        <div><dt>Members</dt><dd>{number.format(data.tree.members)}</dd></div>
        <div><dt>Branches</dt><dd>{number.format(data.tree.branches)}</dd></div>
        <div><dt>Nests</dt><dd>{number.format(data.tree.nests)}</dd></div>
        <div><dt>Status</dt><dd>{data.tree.archivedAt?'Archived':'Open'}</dd></div>
      </dl>
      <div className="admin-tree-charts">
        {[['messages','Messages sent'],['participation','Participation rate'],['nests','Nests created'],['activeNests','Active Nests']].map(([key,title])=><section className="admin-panel" key={key}>
          <h3>{title}</h3><Chart points={data.series.map(entry=>({...entry,value:entry[key]}))} line={key==='participation'} suffix={key==='participation'?'%':''}/>
        </section>)}
      </div>
      <p className="admin-note">Historical participation uses current membership. Older Nest creation dates may be unavailable.</p>
    </>}
  </Modal>;
}

export function OwnerSupport({tree,onClose,onSent,viaUser=false}){
  const [messages,setMessages]=useState([]),[more,setMore]=useState(false),[body,setBody]=useState('');
  const [error,setError]=useState(''),[sending,setSending]=useState(false),[loading,setLoading]=useState(true),[sent,setSent]=useState(false);
  const url=`/admin/${viaUser?'users':'trees'}/${encodeURIComponent(tree.id)}/support`;
  useEffect(()=>{
    let active=true;
    const load=()=>api(url).then(result=>{
      if(active){setMessages(previous=>[...previous.filter(row=>row.id<(result.messages[0]?.id??0)),...result.messages]);setMore(result.more);setLoading(false);}
    }).catch(err=>{if(active){setError(err.message);setLoading(false);}});
    void load();
    const timer=setInterval(load,8000);
    return()=>{active=false;clearInterval(timer);};
  },[url]);
  async function earlier(){
    try{
      const result=await api(`${url}?before=${messages[0].id}`);
      setMessages(previous=>[...result.messages.filter(row=>!previous.some(message=>message.id===row.id)),...previous]);setMore(result.more);
    }catch(err){setError(err.message);}
  }
  async function send(event){
    event.preventDefault();if(sending||!body.trim())return;
    setSending(true);setError('');
    try{
      const result=await post(url,{body,ownerId:tree.ownerId});
      setMessages(previous=>previous.some(row=>row.id===result.message.id)?previous:[...previous,result.message]);
      setBody('');setSent(true);onSent('Message sent from Churp Support.');
    }catch(err){setError(err.message);}
    finally{setSending(false);}
  }
  return <Modal title={`Message ${tree.owner}`} subtitle={tree.name} onClose={onClose} wide backdropClass="admin-tree-modal">
    <p className="admin-note">Replies are shared with platform admins.</p>
    {loading&&<p role="status">Loading support conversation…</p>}
    {sent&&<p role="status">Message sent.</p>}
    {more&&messages.length>0&&<button type="button" className="text-button" onClick={earlier}>Load earlier messages</button>}
    <div className="admin-owner-history">{messages.map(message=><div key={message.id}>
      <strong>{message.sender==='support'?'Churp Support':tree.owner}</strong>{message.body&&<p>{message.body}</p>}{message.imageId&&<SupportImage id={message.imageId} admin/>}
    </div>)}</div>
    {error&&<p role="alert">{error}</p>}
    <form className="admin-tree-compose" onSubmit={send}>
      <label>Message<textarea rows={4} maxLength={4000} value={body} onChange={event=>setBody(event.target.value)}/></label>
      <button type="submit" className="button primary" disabled={sending||loading||!body.trim()}>{sending?'Sending…':'Send as Churp Support'}</button>
    </form>
  </Modal>;
}

function TreeMembers({tree,onClose}){
  const [members,setMembers]=useState(null),[error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    api(`/admin/trees/${encodeURIComponent(tree.id)}/members`).then(result=>{if(active)setMembers(result.members);})
      .catch(err=>{if(active)setError(err.message);});
    return()=>{active=false;};
  },[tree.id]);
  return <Modal title={tree.name+' members'} onClose={onClose} backdropClass="admin-tree-modal">
    {error?<p role="alert">{error}</p>:!members?<p role="status">Loading members…</p>:members.length?
      <div className="admin-table-scroll"><table className="admin-tree-member-table">
        <thead><tr><th scope="col">Name</th><th scope="col">Username</th><th scope="col">Role</th></tr></thead>
        <tbody>{members.map(member=><tr key={member.id}>
          <td><a href={`/admin/users?user=${encodeURIComponent(member.id)}`}>{member.name}</a></td>
          <td>{member.username}</td><td>{label(member.role)}</td>
        </tr>)}</tbody>
      </table></div>:<p>No members found.</p>}
  </Modal>;
}

function ArchiveTree({tree,onClose,onArchived}){
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function archive(){
    setBusy(true);setError('');
    try{
      await post(`/admin/trees/${encodeURIComponent(tree.id)}/archive`);
      onArchived();
    }catch(err){setError(err.message);setBusy(false);}
  }
  return <Modal title={`Archive ${tree.name}?`} onClose={()=>{if(!busy)onClose();}} backdropClass="admin-tree-modal">
    <p>This Tree will move to Archived trees and its Nests will be unavailable to members. Its history will be retained.</p>
    {error&&<p role="alert">{error}</p>}
    <button type="button" className="button primary" disabled={busy} onClick={archive}>{busy?'Archiving…':'Archive Tree'}</button>
  </Modal>;
}

export default function AdminTrees({Chart}){
  const [period,setPeriod]=useState('month'),[filters,setFilters]=useState({}),[page,setPage]=useState(1);
  const [order,setOrder]=useState({sort:'name',direction:'asc'}),[data,setData]=useState(null);
  const [loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [archived,setArchived]=useState(false),[revision,setRevision]=useState(0);
  const [dialog,setDialog]=useState(null),[menu,setMenu]=useState(null);
  const query=new URLSearchParams({period,page,view:archived?'archived':'active',...order,...filters}).toString();
  useEffect(()=>{
    let active=true;
    setLoading(true);setError('');
    const timer=setTimeout(()=>api(`/admin/trees?${query}`).then(result=>{
      if(active)setData(result);
    }).catch(err=>{if(active){setError(err.message);setData(null);}}).finally(()=>{if(active)setLoading(false);}),200);
    return()=>{active=false;clearTimeout(timer);};
  },[query,revision]);
  function switchView(next){
    setArchived(next);setPage(1);setMenu(null);setData(null);setLoading(true);
  }
  function filter(key,value){setPage(1);setFilters(previous=>({...previous,[key]:value}));}
  function sort(key){setPage(1);setOrder(previous=>({sort:key,direction:previous.sort===key&&previous.direction==='asc'?'desc':'asc'}));}
  function open(tree,kind){setMenu(null);setDialog({tree,kind});}
  const pages=data?Math.max(1,Math.ceil(data.total/data.size)):1;
  return <>
    <header className="admin-header"><h1>{archived?'Archived trees':'Trees'}</h1>{archived&&<button type="button" className="admin-archive-button" onClick={()=>switchView(false)}>Back to Trees</button>}</header>
    {notice&&<p role="status">{notice}</p>}
    <section className="admin-panel admin-user-directory" aria-label="Tree directory" aria-busy={loading}>
      <div className="admin-users-tools">
        <strong role="status">{loading?'Updating Trees…':data?`${number.format(data.total)} matching ${data.total===1?'Tree':'Trees'}`:''}</strong>
        <Period value={period} onChange={value=>{setPage(1);setPeriod(value);}}/>
        <button type="button" onClick={()=>{setFilters({});setPage(1);}}>Clear searches</button>
      </div>
      <p>Activity uses the selected calendar period in Mountain Time. Membership and structure counts are current. Use two dots for ranges, such as 1..5.</p>
      {error&&<p className="admin-warning" role="alert">{error}</p>}
      <div className="admin-table-scroll"><table className="admin-users-table">
        <thead><tr>{columns.map(([key,name])=><th key={key} scope="col" aria-sort={order.sort===key?(order.direction==='asc'?'ascending':'descending'):undefined}>
          <button type="button" onClick={()=>sort(key)}>{name}{order.sort===key?(order.direction==='asc'?' ↑':' ↓'):''}</button>
        </th>)}<th scope="col">Options</th></tr>
        <tr>{columns.map(([key,name,placeholder])=><td key={key}>
          <input type="search" aria-label={`Search ${name}`} placeholder={placeholder} value={filters[key]||''} onChange={event=>filter(key,event.target.value)}/>
        </td>)}<td/></tr></thead>
        <tbody>{data?.rows.map(tree=><tr key={tree.id}>
          {columns.map(([key])=><td key={key}>{key==='members'?<button className="admin-tree-member-count" type="button"
            aria-label={`View members of ${tree.name}`} onClick={()=>open(tree,'members')}>{value(tree,key)}</button>:value(tree,key)}</td>)}
          <td><AdminRowOptions name={tree.name} open={menu===tree.id}
            onToggle={()=>setMenu(menu===tree.id?null:tree.id)} onClose={()=>setMenu(null)}>
            <button type="button" onClick={()=>open(tree,'statistics')}>Statistics</button>
            {tree.ownerAvailable===1&&<button type="button" onClick={()=>open({...tree,owner:ownerName(tree)},'message')}>Message</button>}
            {!archived&&<button type="button" onClick={()=>open(tree,'archive')}>Archive</button>}
          </AdminRowOptions></td>
        </tr>)}
        {!loading&&data?.total===0&&<tr><td colSpan={columns.length+1}>No Trees match these searches.</td></tr>}</tbody>
      </table></div>
      {data&&pages>1&&<div className="admin-users-tools admin-users-pages">
        <button type="button" disabled={loading||data.page<=1} onClick={()=>setPage(data.page-1)}>Previous</button>
        <span>Page {data.page} of {pages}</span>
        <button type="button" disabled={loading||data.page>=pages} onClick={()=>setPage(data.page+1)}>Next</button>
      </div>}
    </section>
    {!archived&&<div><button type="button" className="admin-archive-button" onClick={()=>switchView(true)}>Archived trees</button></div>}
    {dialog?.kind==='members'&&<TreeMembers tree={dialog.tree} onClose={()=>setDialog(null)}/>}
    {dialog?.kind==='archive'&&<ArchiveTree tree={dialog.tree} onClose={()=>setDialog(null)} onArchived={()=>{
      setDialog(null);setNotice('Tree moved to Archived trees.');setRevision(current=>current+1);
    }}/>}
    {dialog?.kind==='statistics'&&<TreeStatistics tree={dialog.tree} initialPeriod={period} onClose={()=>setDialog(null)} Chart={Chart}/>}
    {dialog?.kind==='message'&&<OwnerSupport tree={dialog.tree} onClose={()=>setDialog(null)} onSent={setNotice}/>}
  </>;
}

import SuspensionDialog from './SuspensionDialog';
import React,{useEffect,useId,useRef,useState} from 'react';
import {OwnerSupport} from './AdminTrees';
import AdminRowOptions from './AdminRowOptions';
import {Modal} from './components';
import {api,patch,post} from './api';

const columns=[
  ['first_name','First Name'],['last_name','Last Name'],['username','Username'],['status','Account status',['Active','Suspended']],['reportCount','Reports against account','count'],
  ['signup','Signed up','date'],['lastActive','Last active','activity'],['treesJoined','Trees joined','joined'],
  ['email','Recovery email'],['access','Admin rights',['Platform admin','Standard user']],['treesOwned','Trees owned','count'],['recovery','Recovery email status',['Verified','Unverified','None']],
  ['signIn','Sign-in methods',['Password','Google','Password and Google','None']],
  ['ageGroup','Age group',['Adult','Minor','Unknown']],['parentLink','Parent link',['Linked','Pending','Unlinked']],
  ['id','User ID'],
];
const count=new Intl.NumberFormat('en-US');
const format=value=>typeof value==='number'?count.format(value):value??'—';

function ColumnSearch({name,type,value,onChange}){
  const label=`Search ${name}`;
  if(Array.isArray(type))return <select aria-label={label} value={value} onChange={e=>onChange(e.target.value)}>
    <option value="">All</option>{type.map(option=><option key={option}>{option}</option>)}
  </select>;
  const placeholder={date:'YYYY-MM-DD',activity:'Date or none',count:'Count or range',joined:'Count, range, or Tree name'};
  return <input type="search" aria-label={label} placeholder={placeholder[type]||'Search'} value={value} onChange={e=>onChange(e.target.value)}/>;
}

function EditableCell({user,field,onSave}){
  const [editing,setEditing]=useState(false),[value,setValue]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(null);
  const saving=useRef(false),trigger=useRef(null),errorId=useId();
  const email=field==='email';
  const label=columns.find(([key])=>key===field)[1];
  async function save(input,retryPending=false){
    if(saving.current)return;
    const next=input.value.trim(), original=user[field]??'';
    if(next===original&&!(email&&user.emailPending&&retryPending)){setEditing(false);return;}
    if(!input.validity.valid){setError(email?'Enter a valid email address.':'Enter a value.');return;}
    saving.current=true;setBusy(true);setError(null);
    const url=`/admin/users/${encodeURIComponent(user.id)}`;
    try {
      const result=await patch(`${url}/${email?'recovery-email':'profile'}`,email?{email:next}:{field,value:next});
      setEditing(false);
      const message=email
        ? result.verificationSent?'Recovery email saved. Verification email sent.':'Recovery email saved. Verification email could not be sent. Press Enter on the address to retry.'
        : 'Profile updated.';
      onSave(message,user.id,email?{email:result.email,emailPending:true,recovery:'Unverified'}:undefined);
    } catch(error){setError(error.message);}
    finally{saving.current=false;setBusy(false);}
  }
  return <div className="admin-editable-cell">
    <button ref={trigger} type="button" className={`admin-edit-cell-trigger${email&&user.emailPending?' admin-email-pending':''}`} aria-label={`Edit ${label} for ${user.name}`}
      hidden={editing} onClick={()=>{setValue(user[field]??'');setError(null);setEditing(true);}}>
      {format(user[field])}
    </button>
    {editing&&<div className="admin-cell-edit">
      <input autoFocus type={email?'email':'text'} required={field!=='last_name'} maxLength={email?254:80} aria-label={label}
        aria-invalid={!!error} aria-describedby={error?errorId:undefined} readOnly={busy} value={value}
        onChange={e=>{setValue(e.target.value);setError(null);}} onBlur={e=>void save(e.currentTarget)}
        onKeyDown={e=>{
          if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();void save(e.currentTarget,true);}
          if(e.key==='Escape'&&!saving.current){
            e.preventDefault();setEditing(false);setError(null);
            requestAnimationFrame(()=>trigger.current?.focus());
          }
        }}/>
      {error&&<p id={errorId} role="alert">{error}</p>}
    </div>}
  </div>;
}

function UserOptions({user,open,onToggle,onClose,onReset,onDelete,onSupport,onSuspend,archived=false}){
  return <AdminRowOptions name={user.name} open={open} onToggle={onToggle} onClose={onClose}>
    {!archived&&<button type="button" onClick={onReset}>Password Reset</button>}
    {!archived&&<button type="button" onClick={onSupport}>Support conversation</button>}
    {!archived&&user.access!=='Platform admin'&&<button type="button" onClick={onSuspend}>{user.status==='Suspended'?'Manage suspension':'Suspend account'}</button>}
    {(archived||user.access!=='Platform admin')&&<button type="button" onClick={onDelete}>{archived?'Delete Forever':'Delete Account'}</button>}
  </AdminRowOptions>;
}

function DeleteAccount({user,onClose,onDeleted}){
  const [trees,setTrees]=useState(null),[transfers,setTransfers]=useState({}),[confirmation,setConfirmation]=useState('');
  const [pending,setPending]=useState(false),[error,setError]=useState(null);
  const url=`/admin/users/${encodeURIComponent(user.id)}/deletion`;
  useEffect(()=>{
    let active=true;
    api(url).then(result=>{if(active)setTrees(result.owned_trees);}).catch(err=>{if(active)setError(err.message);});
    return()=>{active=false;};
  },[url]);
  async function remove(event){
    event.preventDefault();setPending(true);setError(null);
    try {
      await api(url,{method:'DELETE',body:{confirmation,transfers}});
      onDeleted();
    }catch(err){setError(err.message);setPending(false);}
  }
  return <section className="admin-panel admin-user-help" aria-labelledby="delete-account-title">
    <div><h2 id="delete-account-title">Archive {user.name} (@{user.username})?</h2><button type="button" disabled={pending} onClick={onClose}>Cancel</button></div>
    <p>Archiving signs the user out, removes account access, and releases the username for reuse.</p>
    {error&&<p className="admin-warning" role="alert">{error}</p>}
    {trees&&<form className="admin-delete-form" onSubmit={remove}>
      {trees.map(tree=>tree.members.length?<label key={tree.id}>New owner for {tree.name}
        <select required value={transfers[tree.id]||''} onChange={e=>setTransfers(previous=>({...previous,[tree.id]:e.target.value}))}>
          <option value="">Choose a current member</option>
          {tree.members.map(member=><option value={member.id} key={member.id}>{member.name} (@{member.username})</option>)}
        </select></label>:<p key={tree.id}>{tree.name} has no other members and will be archived.</p>)}
      <label>Type DELETE to confirm <input value={confirmation} onChange={e=>setConfirmation(e.target.value)} autoComplete="off"/></label>
      <button type="submit" disabled={pending||confirmation!=='DELETE'||trees.some(tree=>tree.members.length&&!transfers[tree.id])}>{pending?'Archiving…':'Archive account'}</button>
    </form>}
  </section>;
}

function PasswordHelp({user,onClose}){
  const password=user.signIn.startsWith('Password');
  const [sending,setSending]=useState(false),[notice,setNotice]=useState(null);
  const [temporary,setTemporary]=useState(null),[issuing,setIssuing]=useState(false),[draft,setDraft]=useState('');
  async function createTemporary(){
    setIssuing(true);setNotice(null);
    try{
      const result=await post(`/admin/users/${encodeURIComponent(user.id)}/temporary-password`,draft?{password:draft}:{});
      setTemporary(result);setDraft(result.temporaryPassword);
    }
    catch(error){setNotice({text:error.message,error:true});}
    finally{setIssuing(false);}
  }
  async function sendReset(){
    setSending(true);setNotice(null);
    try {
      await post(`/admin/users/${encodeURIComponent(user.id)}/password-reset`);
      setNotice({text:'Reset email sent to the verified recovery address.'});
    } catch(error) {
      setNotice({text:error.message,error:true});
    } finally {
      setSending(false);
    }
  }
  return <section className="admin-panel admin-user-help" aria-labelledby="password-help">
    <div><h2 id="password-help">Password help for {user.name}</h2><button type="button" onClick={onClose}>Close</button></div>
    {user.status==='Deleted'?<p>This account has been deleted.</p>:
      !password?<p>A temporary password lets this user set a Churp password using their username.</p>:
      user.recovery==='Verified'?<p>Ask the user to open Churp, choose <strong>Forgot password?</strong> on the sign-in screen, and enter <strong>{user.username}</strong>. Churp emails a one-use link to their verified recovery address.</p>:
      <p>Email reset requires a verified recovery address. You can create a temporary password to help a locked-out user sign in.</p>}
    {user.status==='Active'&&password&&user.recovery==='Verified'&&
      <button type="button" disabled={sending} onClick={sendReset}>{sending?'Sending…':'Send password reset email'}</button>}
    {user.status==='Active'&&<form className="admin-temporary-password" onSubmit={e=>{e.preventDefault();void createTemporary();}}>
      <label>Temporary password <input value={draft} onChange={e=>setDraft(e.target.value)} minLength={8} maxLength={128}
        placeholder="Leave blank to generate" autoComplete="off" spellCheck={false} aria-describedby="temporary-password-help"/></label>
      <button type="submit" disabled={issuing}>{issuing?'Saving…':temporary?'Replace temporary password':'Create temporary password'}</button>
      <p id="temporary-password-help">{temporary?.temporaryPassword===draft
        ?'Temporary password saved. Share it privately. It expires in one hour and works once.'
        :'Enter your own password, or leave the field blank to generate one.'}</p>
    </form>}
    {notice&&<p role={notice.error?'alert':'status'}>{notice.text}</p>}
  </section>;
}

function AdminRightsCell({user,onSave}){
  const [saving,setSaving]=useState(false),[error,setError]=useState(null);
  const checked=user.access==='Platform admin';
  async function change(enabled){
    setSaving(true);setError(null);
    try{
      await patch(`/admin/users/${encodeURIComponent(user.id)}/admin-rights`,{enabled});
      onSave(enabled?'Admin rights granted.':'Admin rights removed.',user.id,{access:enabled?'Platform admin':'Standard user'});
    }catch(err){setError(err.message);}
    finally{setSaving(false);}
  }
  return <>
    <input className="admin-rights-checkbox" type="checkbox" aria-label={`Admin rights for ${user.name}`}
      checked={checked} disabled={saving} onChange={event=>void change(event.target.checked)}/>
    {error&&<p className="admin-rights-error" role="alert">{error}</p>}
  </>;
}

function JoinedTrees({user,onClose}){
  const [trees,setTrees]=useState(null),[error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    api(`/admin/users/${encodeURIComponent(user.id)}/trees`).then(result=>{if(active)setTrees(result.trees);})
      .catch(err=>{if(active)setError(err.message);});
    return()=>{active=false;};
  },[user.id]);
  return <Modal title={`Trees joined by ${user.name}`} onClose={onClose}>
    {error?<p role="alert">{error}</p>:!trees?<p role="status">Loading Trees…</p>:trees.length?
      <ul>{trees.map(tree=><li key={tree.id}>{tree.name}</li>)}</ul>:<p>This user has joined no active Trees.</p>}
  </Modal>;
}

function ActiveUsers({onArchive}){
  const initialUser=new URLSearchParams(window.location.search).get('user');
  const [fields,setFields]=useState(()=>initialUser?{id:initialUser}:{}),[page,setPage]=useState(1),[size,setSize]=useState(25);
  const [order,setOrder]=useState({sort:'signup',direction:'desc'}),[optional,setOptional]=useState(()=>initialUser?['id']:[]);
  const [result,setResult]=useState(null),[error,setError]=useState(null),[loading,setLoading]=useState(true);
  const [help,setHelp]=useState(null),[deletion,setDeletion]=useState(null),[menu,setMenu]=useState(null);
  const [suspensionUser,setSuspensionUser]=useState(null);
  const [supportUser,setSupportUser]=useState(null),[treesUser,setTreesUser]=useState(null);
  const [refresh,setRefresh]=useState(0),[notice,setNotice]=useState(null);
  function clearUserLink(){
    if(!initialUser)return;
    const url=new URL(window.location.href);url.searchParams.delete('user');history.replaceState({},'',url);
  }
  function saved(message,id,changes){
    setNotice(message);
    if(changes)setResult(previous=>previous&&({...previous,rows:previous.rows.map(row=>row.id===id?{...row,...changes}:row)}));
    setRefresh(current=>current+1);
  }
  const search=new URLSearchParams({...order,page,size,...Object.fromEntries(Object.entries(fields).filter(([,value])=>value.trim()))}).toString();
  useEffect(()=>{
    let current=true;
    setLoading(true);setError(null);
    const timer=setTimeout(()=>{
      api(`/admin/users?${search}`).then(data=>{if(current)setResult(data);}).catch(err=>{
        if(current){setError(err);if(err.status===401||err.status===403){setResult(null);setTreesUser(null);setHelp(null);setDeletion(null);setMenu(null);}}
      }).finally(()=>{if(current)setLoading(false);});
    },200);
    return()=>{current=false;clearTimeout(timer);};
  },[search,refresh]);
  const visible=columns.filter(([key],i)=>i<10||optional.includes(key));
  const change=(key,value)=>{if(key==='id')clearUserLink();setPage(1);setFields(previous=>({...previous,[key]:value}));};
  const sort=key=>{setPage(1);setOrder(previous=>({sort:key,direction:previous.sort===key&&previous.direction==='asc'?'desc':'asc'}));};
  const pages=result?Math.max(1,Math.ceil(result.total/result.size)):1;
  return <>
    <header className="admin-header"><h1>Users</h1></header>
    {notice&&<p role="status">{notice}</p>}
    {help&&<PasswordHelp key={help.id} user={help} onClose={()=>setHelp(null)}/>}
    {deletion&&<DeleteAccount key={deletion.id} user={deletion} onClose={()=>setDeletion(null)} onDeleted={()=>{setDeletion(null);saved('Account moved to Archived.');}}/>}
    <section className="admin-panel admin-user-directory" aria-label="User directory" aria-busy={loading}>
      <div className="admin-users-tools">
        <strong role="status">{loading?'Updating users…':error?'User total unavailable':result?`${count.format(result.total)} matching ${result.total===1?'user':'users'}`:''}</strong>
        <button type="button" onClick={()=>{clearUserLink();setFields({});setPage(1);}}>Clear searches</button>
        <details><summary>Columns</summary><div>{columns.slice(10).map(([key,name])=><label key={key}>
          <input type="checkbox" checked={optional.includes(key)} onChange={e=>{
            const checked=e.target.checked;
            setOptional(current=>checked?[...current,key]:current.filter(item=>item!==key));
            if(!checked)change(key,'');
          }}/>{name}
        </label>)}</div></details>
      </div>
      {error&&<p className="admin-warning" role="alert">{error.message} {error.status===401&&<a href="/">Sign in to Churp</a>}</p>}
      {(!error||![401,403].includes(error.status))&&<>
        <p>Dates use YYYY-MM-DD. Enter a range with two dots, such as 2026-01-01..2026-01-31. Last active uses Mountain Time.</p>
        <div className="admin-table-scroll"><table className="admin-users-table">
          <thead><tr>{visible.map(([key,name])=><th key={key} scope="col" aria-sort={order.sort===key?(order.direction==='asc'?'ascending':'descending'):undefined}>
            <button type="button" onClick={()=>sort(key)}>{name}{order.sort===key?(order.direction==='asc'?' ↑':' ↓'):''}</button>
          </th>)}<th scope="col">Options</th></tr>
          <tr>{visible.map(([key,name,type])=><td key={key}><ColumnSearch name={name} type={type} value={fields[key]||''} onChange={value=>change(key,value)}/></td>)}<td/></tr></thead>
          <tbody>{!error&&result?.rows.map(user=><tr key={user.id}>
            {visible.map(([key])=><td key={key}>{key==='treesJoined'?<button type="button" className="admin-tree-member-count" aria-label={`View Trees joined by ${user.name}`} onClick={()=>setTreesUser(user)}>{format(user[key])}</button>:
              key==='access'?<AdminRightsCell user={user} onSave={saved}/>:user.status==='Active'&&user.access!=='Platform admin'&&
              (key==='name'||key==='first_name'||key==='last_name'||key==='username'||(key==='email'&&(!user.email||user.emailPending)))
              ?<EditableCell user={user} field={key} onSave={saved}/>:key==='email'&&user.email?<span className={user.emailPending?'admin-email-pending':'admin-email-verified'}>{user.email}</span>:format(user[key])}</td>)}
            <td>{(user.status==='Active'||user.status==='Suspended')&&<UserOptions user={user} open={menu===user.id}
              onToggle={()=>setMenu(menu===user.id?null:user.id)} onClose={()=>setMenu(null)}
              onSuspend={()=>{setSuspensionUser(user);setMenu(null);}}
              onSupport={()=>{setSupportUser(user);setMenu(null);}}
              onReset={()=>{setHelp(user);setDeletion(null);setMenu(null);}}
              onDelete={()=>{setDeletion(user);setHelp(null);setMenu(null);}}/>}</td>
          </tr>)}
          {!loading&&!error&&result?.total===0&&<tr><td colSpan={visible.length+1}>No users match these searches.</td></tr>}</tbody>
        </table></div>
        {result&&!error&&<div className="admin-users-tools admin-users-pages">
          <label>Rows per page <select value={size} onChange={e=>{setPage(1);setSize(Number(e.target.value));}}>{[25,50,100].map(value=><option key={value}>{value}</option>)}</select></label>
          <button type="button" disabled={loading||result.page<=1} onClick={()=>setPage(result.page-1)}>Previous</button>
          <span>Page {result.page} of {pages}</span>
          <button type="button" disabled={loading||result.page>=pages} onClick={()=>setPage(result.page+1)}>Next</button>
        </div>}
      </>}
    </section>
    <p className="admin-note"><span className="admin-email-pending">Dark red</span> email addresses are pending verification.</p>
    <div><button className="admin-archive-button" type="button" onClick={onArchive}>Archived</button></div>
    {treesUser&&<JoinedTrees user={treesUser} onClose={()=>setTreesUser(null)}/>}
    {suspensionUser&&<SuspensionDialog user={suspensionUser} onClose={()=>setSuspensionUser(null)}
      onSaved={message=>{setSuspensionUser(null);saved(message);}}/>}
    {supportUser&&<OwnerSupport viaUser tree={{id:supportUser.id,ownerId:supportUser.id,owner:supportUser.name}}
      onClose={()=>setSupportUser(null)} onSent={setNotice}/>} 
  </>;
}

const archiveDate=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeZone:'America/Denver'});

function ArchivedUsers({onBack}){
  const [name,setName]=useState(''),[page,setPage]=useState(1),[refresh,setRefresh]=useState(0);
  const [data,setData]=useState(null),[error,setError]=useState(null),[loading,setLoading]=useState(true);
  const [menu,setMenu]=useState(null),[target,setTarget]=useState(null),[confirmation,setConfirmation]=useState('');
  const [pending,setPending]=useState(false),[deletionError,setDeletionError]=useState(null);
  useEffect(()=>{
    let active=true;
    setLoading(true);setError(null);
    const timer=setTimeout(()=>{
      api(`/admin/archived-users?${new URLSearchParams({name,page})}`).then(result=>{
        if(active)setData(result);
      }).catch(err=>{if(active){setError(err.message);setData(null);}}).finally(()=>{if(active)setLoading(false);});
    },200);
    return()=>{active=false;clearTimeout(timer);};
  },[name,page,refresh]);
  async function deleteForever(event){
    event.preventDefault();setPending(true);setDeletionError(null);
    try{
      await api(`/admin/archived-users/${encodeURIComponent(target.id)}`,{method:'DELETE',body:{confirmation}});
      setTarget(null);setRefresh(value=>value+1);
    }catch(error){setDeletionError(error.message);}
    finally{setPending(false);}
  }
  const pages=data?Math.max(1,Math.ceil(data.total/data.size)):1;
  return <>
    <header className="admin-header"><h1>Users</h1><button type="button" className="admin-archive-button" onClick={onBack}>Back to Users</button></header>
    {target&&<section className="admin-panel admin-user-help" aria-labelledby="admin-delete-forever">
      <div><h2 id="admin-delete-forever">Delete {target.name} forever?</h2>
        <button type="button" disabled={pending} onClick={()=>setTarget(null)}>Cancel</button></div>
      <p>This permanently removes the archived account. Shared conversations retain their anonymous message history.</p>
      <form className="admin-delete-form" onSubmit={deleteForever}>
        <label>Type DELETE FOREVER to confirm <input value={confirmation} onChange={e=>setConfirmation(e.target.value)} autoComplete="off"/></label>
        <button type="submit" disabled={pending||confirmation!=='DELETE FOREVER'}>{pending?'Deleting…':'Delete Forever'}</button>
        {deletionError&&<p role="alert">{deletionError}</p>}
      </form>
    </section>}
    <section className="admin-panel admin-user-directory" aria-labelledby="admin-archived-heading" aria-busy={loading}>
      <div className="admin-users-tools"><h2 id="admin-archived-heading">Archived</h2>
        <span role="status">{loading?'Loading archived accounts…':data?`${count.format(data.total)} matching ${data.total===1?'account':'accounts'}`:''}</span></div>
      {error&&<p className="admin-warning" role="alert">{error}</p>}
      <div className="admin-table-scroll"><table className="admin-users-table">
        <thead><tr><th scope="col">Display name</th><th scope="col">Archived on</th><th scope="col">Options</th></tr>
          <tr><td><ColumnSearch name="Display name" value={name} onChange={value=>{setName(value);setPage(1);}}/></td><td/><td/></tr>
        </thead>
        <tbody>{data?.rows.map(user=><tr key={user.id}>
          <td>{user.name}</td><td>{archiveDate.format(user.archivedAt)}</td>
          <td><UserOptions archived user={user} open={menu===user.id}
            onToggle={()=>setMenu(menu===user.id?null:user.id)} onClose={()=>setMenu(null)}
            onDelete={()=>{setTarget(user);setConfirmation('');setDeletionError(null);setMenu(null);}}/></td>
        </tr>)}
        {!loading&&!error&&data?.total===0&&<tr><td colSpan={3}>No archived accounts match this search.</td></tr>}</tbody>
      </table></div>
      {data&&pages>1&&<div className="admin-users-tools admin-users-pages">
        <button type="button" disabled={loading||data.page<=1} onClick={()=>setPage(data.page-1)}>Previous</button>
        <span>Page {data.page} of {pages}</span>
        <button type="button" disabled={loading||data.page>=pages} onClick={()=>setPage(data.page+1)}>Next</button>
      </div>}
    </section>
  </>;
}

export default function AdminUsers(){
  const [archived,setArchived]=useState(false);
  return archived?<ArchivedUsers onBack={()=>setArchived(false)}/>:<ActiveUsers onArchive={()=>setArchived(true)}/>;
}

import React,{useEffect,useState} from 'react';
import {api,post} from './api';

const columns=[
  ['name','Display name'],['username','Username'],['status','Account status',['Active','Deleted']],
  ['signup','Signed up','date'],['lastActive','Last active','activity'],['treesJoined','Trees joined','count'],
  ['treesOwned','Trees owned','count'],['email','Recovery email'],['recovery','Recovery email status',['Verified','Unverified','None']],
  ['signIn','Sign-in methods',['Password','Google','Password and Google','None']],
  ['ageGroup','Age group',['Adult','Minor','Unknown']],['parentLink','Parent link',['Linked','Pending','Unlinked']],
  ['access','Platform access',['Platform admin','Standard user']],['id','User ID'],
];
const count=new Intl.NumberFormat('en-US');
const format=value=>typeof value==='number'?count.format(value):value??'—';

function ColumnSearch({name,type,value,onChange}){
  const label=`Search ${name}`;
  if(Array.isArray(type))return <select aria-label={label} value={value} onChange={e=>onChange(e.target.value)}>
    <option value="">All</option>{type.map(option=><option key={option}>{option}</option>)}
  </select>;
  const placeholder={date:'YYYY-MM-DD',activity:'Date or none',count:'Count or range'};
  return <input type="search" aria-label={label} placeholder={placeholder[type]||'Search'} value={value} onChange={e=>onChange(e.target.value)}/>;
}

function PasswordHelp({user,onClose}){
  const password=user.signIn.startsWith('Password');
  const [sending,setSending]=useState(false),[notice,setNotice]=useState(null);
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
      !password?<p>{user.signIn==='Google'?'This user signs in with Google. Direct them to Google Account Recovery.':'This account has no password sign-in method.'}</p>:
      user.recovery==='Verified'?<p>Ask the user to open Churp, choose <strong>Forgot password?</strong> on the sign-in screen, and enter <strong>{user.username}</strong>. Churp emails a one-use link to their verified recovery address.</p>:
      <p>This account needs a verified recovery email for password reset. If the user is still signed in, direct them to <strong>Your corner → Account settings → Password and account recovery</strong>.</p>}
    {user.status==='Active'&&password&&user.recovery==='Verified'&&
      <button type="button" disabled={sending} onClick={sendReset}>{sending?'Sending…':'Send password reset email'}</button>}
    {notice&&<p role={notice.error?'alert':'status'}>{notice.text}</p>}
  </section>;
}

export default function AdminUsers(){
  const [fields,setFields]=useState({}),[page,setPage]=useState(1),[size,setSize]=useState(25);
  const [order,setOrder]=useState({sort:'signup',direction:'desc'}),[optional,setOptional]=useState([]);
  const [result,setResult]=useState(null),[error,setError]=useState(null),[loading,setLoading]=useState(true);
  const [help,setHelp]=useState(null);
  const search=new URLSearchParams({...order,page,size,...Object.fromEntries(Object.entries(fields).filter(([,value])=>value.trim()))}).toString();
  useEffect(()=>{
    let current=true;
    setLoading(true);setError(null);
    const timer=setTimeout(()=>{
      api(`/admin/users?${search}`).then(data=>{if(current)setResult(data);}).catch(err=>{
        if(current){setError(err);if(err.status===401||err.status===403){setResult(null);setHelp(null);}}
      }).finally(()=>{if(current)setLoading(false);});
    },200);
    return()=>{current=false;clearTimeout(timer);};
  },[search]);
  const visible=columns.filter(([key],i)=>i<6||optional.includes(key));
  const change=(key,value)=>{setPage(1);setFields(previous=>({...previous,[key]:value}));};
  const sort=key=>{setPage(1);setOrder(previous=>({sort:key,direction:previous.sort===key&&previous.direction==='asc'?'desc':'asc'}));};
  const pages=result?Math.max(1,Math.ceil(result.total/result.size)):1;
  return <>
    <header className="admin-header"><h1>Users</h1></header>
    <section className="admin-panel admin-user-directory" aria-label="User directory" aria-busy={loading}>
      <div className="admin-users-tools">
        <strong role="status">{loading?'Updating users…':error?'User total unavailable':result?`${count.format(result.total)} matching ${result.total===1?'user':'users'}`:''}</strong>
        <button type="button" onClick={()=>{setFields({});setPage(1);}}>Clear searches</button>
        <details><summary>Columns</summary><div>{columns.slice(6).map(([key,name])=><label key={key}>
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
          </th>)}</tr>
          <tr>{visible.map(([key,name,type])=><td key={key}><ColumnSearch name={name} type={type} value={fields[key]||''} onChange={value=>change(key,value)}/></td>)}</tr></thead>
          <tbody>{!loading&&!error&&result?.rows.map(user=><tr key={user.id}>
            {visible.map(([key])=><td key={key}>{format(user[key])}{key==='name'&&
              <button className="admin-password-help-button" type="button" aria-label={`Password help for ${user.name}`} onClick={()=>setHelp(user)}>Password help</button>}
            </td>)}
          </tr>)}
          {!loading&&!error&&result?.total===0&&<tr><td colSpan={visible.length}>No users match these searches.</td></tr>}</tbody>
        </table></div>
        {result&&!error&&<div className="admin-users-tools admin-users-pages">
          <label>Rows per page <select value={size} onChange={e=>{setPage(1);setSize(Number(e.target.value));}}>{[25,50,100].map(value=><option key={value}>{value}</option>)}</select></label>
          <button type="button" disabled={loading||result.page<=1} onClick={()=>setPage(result.page-1)}>Previous</button>
          <span>Page {result.page} of {pages}</span>
          <button type="button" disabled={loading||result.page>=pages} onClick={()=>setPage(result.page+1)}>Next</button>
        </div>}
      </>}
    </section>
    {help&&<PasswordHelp key={help.id} user={help} onClose={()=>setHelp(null)}/>}
  </>;
}

import AdminSafety from './AdminSafety';
import AccountNameSetup,{needsAccountSetup} from './AccountNameSetup';
import React,{useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import {api,post} from './api';
import AdminTrees from './AdminTrees';
import AdminTickets from './AdminTickets';
import AdminUsers from './AdminUsers';
import './admin-overview.css';

const periods=['day','week','month','year'];
const labels={day:'Day',week:'Week',month:'Month',year:'Year'};
const comparisons={day:'yesterday',week:'last week',month:'last month',year:'last year'};
const defaults={growth:'month',community:'week',retention:'month',premium:'month'};
const formatter=new Intl.NumberFormat('en-US');
const asPercent=new Intl.NumberFormat('en-US',{style:'percent',maximumFractionDigits:1});
const number=value=>value==null?'—':formatter.format(value);
const showTime=(value,options)=>new Intl.DateTimeFormat('en-US',{timeZone:'America/Denver',...options}).format(value);
const cardNames={signups:'New users',active:'Active users',trees:'New Trees',messages:'Messages sent',attention:'Needs attention'};

function comparison(card,period){
 if(card.current==null||card.previous==null)return 'Prior period unavailable';
 const delta=card.current-card.previous;
 if(!delta)return `No change vs. ${comparisons[period]}`;
 const difference=card.previous===0?number(delta):asPercent.format(delta/card.previous);
 return `${delta>0?'+':''}${difference} vs. ${comparisons[period]}`;
}

function PeriodSelect({name,value,onChange,compact}){
 return <label className="admin-period">
   <span className="admin-hidden">{name} period</span>
   <select value={value||''} onChange={event=>onChange(event.target.value)}>
     {!compact&&<option value="">Dashboard period</option>}
     {periods.map(period=><option key={period} value={period}>{labels[period]}</option>)}
   </select>
 </label>;
}

function Panel({title,period,children,className=''}){
 return <section className={`admin-panel ${className}`}>
   <header><h2>{title}</h2>{period}</header>
   {children}
 </section>;
}

function Chart({points,line=false,suffix=''}){
 const [hover,setHover]=useState(null);
 function showPoint(event,point){
   if(event.pointerType==='touch')return;
   const {clientX:x,clientY:y}=event;
   setHover({point,x,y,left:x>window.innerWidth-180,above:y>window.innerHeight-64});
 }
 const known=points.filter(point=>point.value!=null);
 if(!known.length)return <p className="admin-empty">No tracked activity for this period yet.</p>;
 const width=480,height=140,left=38,right=18,baseline=113;
 const highest=Math.max(1,...known.map(point=>point.value));
 const max=Math.ceil(highest/Math.pow(10,Math.floor(Math.log10(highest))))*Math.pow(10,Math.floor(Math.log10(highest)));
 const step=(width-left-right)/points.length;
 const x=index=>left+(index+.5)*step;
 const y=value=>baseline-value/max*(baseline-16);
 const hovered=hover&&points.includes(hover.point)?hover:null;
 const path=points.map((point,index)=>point.value==null?'':`${!index||points[index-1].value==null?'M':'L'} ${x(index)} ${y(point.value)}`).join(' ');
 return <>
   <svg className="admin-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Trend chart. Exact values are available below.">
     {[0,max/2,max].map(value=><g key={value}><line x1={left} x2={width-right} y1={y(value)} y2={y(value)}/><text x={left-6} y={y(value)+4} textAnchor="end">{number(value)}</text></g>)}
     {line&&<path d={path} fill="none" stroke="currentColor" strokeWidth="2"/>}
     {points.map((point,index)=><g key={index}>
       {point.value!=null&&(line?<circle cx={x(index)} cy={y(point.value)} r="3.5" fill="currentColor"/>:
         <rect className={point.complete?'':'partial'} x={x(index)-step*.32} y={y(point.value)} width={step*.64} height={baseline-y(point.value)} rx="2"/>)}
       {point.value!=null&&<rect className="admin-chart-hit" x={x(index)-(line?8:step*.32)}
         y={line?y(point.value)-8:Math.min(y(point.value),baseline-7)} width={line?16:step*.64}
         height={line?16:Math.max(7,baseline-y(point.value))}
         onPointerEnter={event=>showPoint(event,point)} onPointerMove={event=>showPoint(event,point)}
         onPointerLeave={()=>setHover(null)} onPointerCancel={()=>setHover(null)}/>}
       {(points.length<=6||index%2===0||index===points.length-1)&&
         <text x={x(index)} y={baseline+17} textAnchor="middle">{point.label}</text>}
     </g>)}
   </svg>
   {hovered&&createPortal(<div className="admin-chart-tooltip" aria-hidden="true" style={{
     left:hovered.x+(hovered.left?-10:10),top:hovered.y+(hovered.above?-10:10),
     transform:`translate(${hovered.left?'-100%':'0'},${hovered.above?'-100%':'0'})`,
   }}><span>{hovered.point.label}{hovered.point.complete?'':' (partial)'}</span><strong>{number(hovered.point.value)}{suffix}</strong></div>,document.body)}
   <details className="admin-data"><summary>View data</summary><dl>{points.map((point,index)=><div key={index}><dt>{point.label}{point.complete?'':' (partial)'}</dt><dd>{number(point.value)}{point.value==null?'':suffix}</dd></div>)}</dl></details>
 </>;
}

function Retention({rows}){
 return <div className="admin-table-scroll"><table>
   <thead><tr><th scope="col">Signup cohort</th><th scope="col">Users</th>{['30 days','3 months','6 months','1 year'].map(label=><th scope="col" key={label}>{label}</th>)}</tr></thead>
   <tbody>{rows.map((row,index)=><tr key={index}><th scope="row">{row.label}</th><td>{number(row.size)}</td>{row.cells.map((cell,i)=>
     <td key={i} className={cell.rate==null?'admin-cell-empty':'admin-cell-rate'} style={cell.rate==null?undefined:{'--retention-strength':.12+cell.rate*.47}}>
       {cell.status==='measured'?asPercent.format(cell.rate):cell.status==='pending'?'Pending':cell.status==='untracked'?'Not tracked':'—'}
     </td>)}</tr>)}</tbody>
 </table></div>;
}

function Metrics({items}){
 return <dl className="admin-metrics">{items.map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;
}

function Overview(){
 const [period,setPeriod]=useState('day'),[overrides,setOverrides]=useState(defaults);
 const [data,setData]=useState(null),[error,setError]=useState(null),[loading,setLoading]=useState(true);
 const [request,setRequest]=useState(0);
 const search=new URLSearchParams({period,...overrides}).toString();
 useEffect(()=>{
   let current=true;
   setLoading(true);setError(null);
   api(`/admin/overview?${search}`).then(value=>{if(current)setData(value);}).catch(error=>{
     if(current){setError(error);if(error.status===401||error.status===403)setData(null);}
   }).finally(()=>{if(current)setLoading(false);});
   return()=>{current=false;};
 },[search,request]);
 const control=(key,name,compact=false)=><PeriodSelect name={name} compact={compact} value={overrides[key]||(compact?period:undefined)} onChange={value=>setOverrides(previous=>{
   const next={...previous};
   if(value)next[key]=value;else delete next[key];
   return next;
 })}/>;
 return <div className="admin-overview-content" aria-busy={loading}>
     <header className="admin-header">
       <h1>Overview</h1>
       <div className="admin-segments" role="group" aria-label="Dashboard period">{periods.map(value=>
         <button key={value} type="button" aria-pressed={period===value} onClick={()=>{setPeriod(value);setOverrides({});}}>{labels[value]}</button>)}</div>
       <span className="admin-timezone">Mountain Time</span>
       <button type="button" className="admin-refresh" onClick={()=>setRequest(value=>value+1)}>Refresh</button>
       {data&&<time dateTime={new Date(data.updatedAt).toISOString()}>Updated {showTime(data.updatedAt,{hour:'numeric',minute:'2-digit'})}</time>}
     </header>
     {error&&<p className="admin-warning" role="alert">{error.message} {error.status===401&&<a href="/">Sign in to Churp</a>}</p>}
     {loading&&!data&&<p className="admin-empty" role="status">Loading Overview…</p>}
     {data&&<>
       <div className="admin-cards">{Object.entries(cardNames).map(([key,name])=><Panel title={name} key={key} period={control(key,name,true)}>
         <strong className="admin-count">{data.cards[key].partial&&!data.cards[key].current?'—':number(data.cards[key].current)}</strong>
         {key==='active'&&data.cards.active.partial?<p>Known active users. Earlier activity is based on retained sends and sign-ins.</p>:
           key==='trees'&&data.cards.trees.partial?<p>{number(data.cards.trees.current??0)} dated creations. {number(data.cards.trees.undated)} existing Trees have no creation date.</p>:
           <p>{comparison(data.cards[key],data.choices[key])}</p>}
         {key==='messages'&&<small>{number(data.cards.messages.breakdown.nest)} Nest · {number(data.cards.messages.breakdown.private)} private</small>}
         {key==='attention'&&<small>New reports and held sends in the period</small>}
       </Panel>)}</div>
       <div className="admin-growth">
         <Panel title={data.choices.growth==='month'?'New users month over month':'New users over time'} period={control('growth','Signup trend')}><Chart points={data.growth}/></Panel>
         <Panel title="Active users over time" period={control('usage','Active users trend')}><Chart points={data.usage} line/></Panel>
       </div>
       <div className="admin-middle">
         <Panel title="Retention by signup cohort" period={control('retention','Signup cohort')}>
           <Retention rows={data.retention}/>
           <p>Return activity in the seven days starting at each milestone.</p>
         </Panel>
         <div className="admin-stack">
           <Panel title="New-user activation" period={control('activation','New-user activation')}>
             {data.activation?<div className="admin-funnel">{[['Signed up',data.activation.signedUp],['Setup completed',data.activation.setup],['First action',data.activation.activated]].map(([name,value])=><div key={name}><span>{name}</span><strong>{number(value)}</strong><small>{data.activation.signedUp?asPercent.format(value/data.activation.signedUp):'—'}</small></div>)}</div>:
               <p className="admin-empty">No signup cohort has completed its seven-day window yet.</p>}
           </Panel>
           <Panel title="Active Trees" period={control('community','Active Trees')}><Chart points={data.community} line/><p>At least two people posted or responded in the period.</p></Panel>
         </div>
       </div>
       <div className="admin-bottom">
         <Panel title="Premium subscribers" period={control('premium','Premium subscribers')}><p className="admin-empty">Billing not connected</p></Panel>
         <Panel title="Delivery and reliability" period={control('delivery','Delivery and reliability')}>
           <Metrics items={[
             ['Database',data.delivery.databaseOnline?'Online':'Unavailable'],
             ['Scheduled send success',data.delivery.successRate==null?'No attempts':asPercent.format(data.delivery.successRate)],
             ['Currently held sends',number(data.issues.held)],
             ['Last verified backup',data.delivery.lastBackup?showTime(data.delivery.lastBackup,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'No verified backup recorded'],
           ]}/>
         </Panel>
         <Panel title="Safety workload" period={control('safety','Safety workload')}>
           <Metrics items={[
             ['Currently open',number(data.safety.open)],
             ['New this period',number(data.safety.newReports)],
             ['Oldest unresolved',data.safety.oldest==null?'—':`${Math.floor((data.updatedAt-data.safety.oldest)/86400000)} days`],
           ]}/>
         </Panel>
       </div>
       <p className="admin-note">Full activity, Tree creation, and delivery outcome tracking started {showTime(data.trackingSince,{year:'numeric',month:'short',day:'numeric'})}. In-progress periods compare with the same elapsed portion of the prior period.</p>
     </>}
 </div>;
}

export default function AdminDashboard(){
 const users=/^\/admin\/users\/?$/.test(location.pathname);
 const trees=/^\/admin\/trees\/?$/.test(location.pathname);
 const tickets=/^\/admin\/tickets\/?$/.test(location.pathname);
 const safety=/^\/admin\/safety\/?$/.test(location.pathname);
 const [access,setAccess]=useState({loading:true});
 useEffect(()=>{
   let active=true;
   api('/admin/access').then(user=>{if(active)setAccess({allowed:true,user});})
     .catch(error=>{if(active)setAccess({error});});
   return()=>{active=false;};
 },[]);
 if(!access.allowed)return <main className="admin-main">
   {access.loading?<p role="status">Checking admin access…</p>:<>
     <h1>Churp Admin</h1><p role="alert">{access.error.message}</p>
     <a href="/">{access.error.status===401?'Sign in to Churp':'Back to Churp'}</a>
   </>}
 </main>;
 if(needsAccountSetup(access.user))return <AccountNameSetup user={access.user}
   onSaved={user=>setAccess({allowed:true,user})} onLogout={async()=>{await post('/auth/logout');location.assign('/');}}/>;
 return <div className="admin-shell">
   <aside className="admin-sidebar">
     <a className="admin-brand" href="/admin" aria-label="Churp Admin"><img src="/brand/churp-logo.webp" alt="" width="110" height="50"/><strong>Admin</strong></a>
     <nav aria-label="Admin navigation">
       <a href="/admin" aria-current={users||trees||tickets||safety?undefined:'page'}>Overview</a>
       <a href="/admin/users" aria-current={users?'page':undefined}>Users</a>
       <a href="/admin/trees" aria-current={trees?'page':undefined}>Trees</a>
       <a href="/admin/tickets" aria-current={tickets?'page':undefined}>Tickets</a>
       <a href="/admin/safety" aria-current={safety?'page':undefined}>Safety &amp; Moderation</a>
     </nav>
     <a className="admin-back" href="/">Back to Churp</a>
   </aside>
   <main className="admin-main">{users?<AdminUsers/>:trees?<AdminTrees Chart={Chart}/>:tickets?<AdminTickets/>:safety?<AdminSafety/>:<Overview/>}</main>
 </div>;
}

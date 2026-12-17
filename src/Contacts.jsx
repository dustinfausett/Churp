import {isNative} from './native/runtime';
import {pickPhoneContact} from './native/contacts';
import React,{useEffect,useState} from 'react';
import {ArrowLeft,Plus,Search,Upload,Trash2,Pencil,Check,Smartphone} from 'lucide-react';
import Papa from 'papaparse';
import {getCountries} from 'libphonenumber-js/min';
import {normalizePhone} from '../shared/contacts';
import {api,post,patch} from './api';
import {Avatar,Field,Form,Modal} from './components';
export function NavigationArt({kind}){if(kind==='messages')return <svg className="navigation-art art-messages" viewBox="15 250 1220 810" aria-hidden="true" overflow="hidden"><image href="/brand/navigation/messages.webp" width="1254" height="1254"/></svg>;return <img className={`navigation-art art-${kind}`} src={`/brand/navigation/${kind}.webp`} alt="" aria-hidden="true"/>;}
function importedRows(text,filename){
 if(filename.toLowerCase().endsWith('.vcf'))return text.replace(/\r?\n[ \t]/g,'').split(/BEGIN:VCARD/i).slice(1).flatMap(card=>{const lines=card.split(/\r?\n/),name=lines.find(l=>/^FN(?:;[^:]*)?:/i.test(l))?.split(':').slice(1).join(':').replace(/\\[nN]/g,' ').replace(/\\([,;\\])/g,'$1');return lines.filter(l=>/^TEL(?:;[^:]*)?:/i.test(l)).map(l=>({name:name||'Imported contact',phone:l.slice(l.indexOf(':')+1).replace(/^tel:/i,'')}));});
 const result=Papa.parse(text,{header:true,skipEmptyLines:true,transformHeader:h=>h.trim().toLowerCase()});if(result.errors.length)throw new Error('This CSV could not be read. Use columns name and phone.');return result.data.map(r=>({name:r.name||r['full name']||[r['first name'],r['last name']].filter(Boolean).join(' '),phone:r.phone||r['phone number']||r.mobile||r['phone 1 - value']}));
}
export default function Contacts({version,onMessage,notify,initialContact,onInitialContactOpened}){
 const [data,setData]=useState(null),[people,setPeople]=useState([]),[trees,setTrees]=useState([]),[revision,setRevision]=useState(0),[search,setSearch]=useState(''),[house,setHouse]=useState(null),[modal,setModal]=useState(()=>initialContact?{kind:'contact',entity:initialContact}:null),[error,setError]=useState(''),[country,setCountry]=useState('US');
 useEffect(()=>{if(initialContact)onInitialContactOpened?.();},[initialContact]);
 useEffect(()=>{let active=true;Promise.all([api('/contacts'),api('/private/people')]).then(([d,p])=>{if(active){setData(d);setPeople(p.people);setTrees(p.trees||[]);setError('');}}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[version,revision]);
 const reload=()=>setRevision(n=>n+1);async function mutate(fn,text){try{await fn();reload();notify(text);}catch(e){setError(e.message);}}
 function preview(rows){if(rows.length>1000)throw new Error('Choose up to 1,000 contacts at a time.');const prepared=rows.map((r,i)=>{try{return {name:(r.name||'').trim(),phone:normalizePhone(r.phone,country),key:i};}catch{return null;}}).filter(r=>r?.name&&r.phone);if(!prepared.length)throw new Error('No valid contacts found. Check the selected country and the name/phone columns.');setModal({kind:'import',rows:prepared,total:rows.length});}
 const current=data?.birdhouses.find(b=>b.id===house),members=new Set(data?.memberships.filter(m=>m.birdhouse_id===house).map(m=>m.contact_id));
 const contacts=(data?.contacts||[]).filter(c=>(!house||members.has(c.id))&&`${c.name} ${c.phone||''}`.toLowerCase().includes(search.trim().toLowerCase()));
 return <div className="personal-page"><div className="personal-heading"><div><span className="eyebrow">YOUR PEOPLE, YOUR WAY</span><h1>Contacts</h1><p>Personal contacts and Birdhouses, across all your Trees.</p></div><NavigationArt kind="contacts"/></div>
 {error&&<p className="error-banner" role="alert">{error}<button className="text-button" onClick={reload}>Retry</button></p>}
 <div className="personal-actions"><button className="button primary" disabled={!data} onClick={()=>setModal({kind:'add-contact',source:'tree'})}><Plus size={16}/>Add contact</button><button className="button secondary" disabled={!data} onClick={()=>setModal({kind:'add-contact',source:'phone'})}><Upload size={16}/>Import contacts</button></div>
 {!data?<p role="status">Loading your contacts…</p>:<>
 <section className="birdhouses-section"><div className="section-heading"><h2>My Birdhouses</h2><button className="text-button" onClick={()=>setModal({kind:'house'})}><Plus size={16}/>New Birdhouse</button></div><p className="muted small-text">Private lists for organizing your people. They don’t create chats or memberships.</p><div className="birdhouse-grid">{data.birdhouses.map(b=><button className={`birdhouse-card ${house===b.id?'selected':''}`} key={b.id} onClick={()=>setHouse(house===b.id?null:b.id)}><NavigationArt kind="contacts"/><strong>{b.name}</strong><small>{b.contact_count} {b.contact_count===1?'contact':'contacts'}</small></button>)}</div>{!data.birdhouses.length&&<div className="personal-empty"><NavigationArt kind="contacts"/><p>A Birdhouse keeps your contacts together. Create one for family, friends or a calling.</p></div>}</section>
 <section><div className="section-heading"><h2>{current?current.name:'All Contacts'}</h2>{current&&<div className="personal-actions"><button className="text-button" onClick={()=>setHouse(null)}><ArrowLeft size={15}/>All Contacts</button><button className="text-button" onClick={()=>setModal({kind:'house-members',entity:current,ids:[...members]})}>Choose contacts</button><button className="icon-button" aria-label={`Rename ${current.name}`} onClick={()=>setModal({kind:'house',entity:current})}><Pencil size={16}/></button><button className="icon-button danger" aria-label={`Delete ${current.name}`} onClick={()=>setModal({kind:'delete-house',entity:current})}><Trash2 size={16}/></button></div>}</div><label className="personal-search"><Search size={18}/><input aria-label="Search contacts" placeholder="Search your contacts" value={search} onChange={e=>setSearch(e.target.value)}/></label><div className="personal-contact-list">{contacts.map((c,i)=><React.Fragment key={c.id}>{(!i||contacts[i-1].name[0].toLocaleUpperCase()!==c.name[0].toLocaleUpperCase())&&<h3 className="alphabet-heading">{c.name[0].toLocaleUpperCase()}</h3>}<button className="personal-contact" onClick={()=>setModal({kind:'contact',entity:c})}><span className="contact-initial">{c.name[0]}</span><span><strong>{c.name}</strong><small>{c.phone||'Churp contact'}{c.phone&&c.linked_user_id?' · Churp':''}</small></span></button></React.Fragment>)}</div>{!contacts.length&&<p className="personal-empty">{search?'No matching contacts.':'No contacts here yet. Add people or import only the contacts you choose.'}</p>}</section>
 {!!data.contacts.length&&<button className="text-button danger remove-imports" onClick={()=>setModal({kind:'clear'})}>Remove all saved contacts</button>}
 </>}
 {modal?.kind==='add-contact'&&<AddContactsDialog onMessage={id=>{setModal(null);onMessage(id);}} initialSource={modal.source} data={data} people={people} trees={trees} country={country} setCountry={setCountry} initialHouse={house} onClose={()=>setModal(null)} onPreview={preview} onSaved={result=>{reload();setModal(null);notify(result?.assigned?`${result.assigned} ${result.assigned===1?'person added':'people added'} to your Birdhouse.`:result?.added?`${result.added} ${result.added===1?'contact added':'contacts added'}.`:'Contact saved.');}}/>}
 {modal?.kind==='contact'&&<Modal title={modal.entity?'Contact details':'Add a contact'} onClose={()=>setModal(null)}><ContactEditor entity={modal.entity} people={people} trees={trees} country={country} setCountry={setCountry} birdhouses={data?.birdhouses||[]} initialHouse={house} onSaved={()=>{reload();setModal(null);}}/>{modal.entity&&<div className="personal-actions">{modal.entity.linked_user_id&&people.some(p=>p.id===modal.entity.linked_user_id)&&<button className="button secondary" onClick={()=>{onMessage(modal.entity.linked_user_id);setModal(null);}}>Message in Churp</button>}<button className="text-button danger" onClick={()=>setModal({kind:'delete-contact',entity:modal.entity})}>Delete contact</button></div>}</Modal>}
 {modal?.kind==='house'&&<Modal title={modal.entity?'Rename Birdhouse':'Create Birdhouse'} onClose={()=>setModal(null)}><Form submit="Save Birdhouse" onSubmit={async form=>{await(modal.entity?patch(`/birdhouses/${modal.entity.id}`,{name:form.get('name')}):post('/birdhouses',{name:form.get('name')}));reload();setModal(null);}}><Field label="Birdhouse name" name="name" defaultValue={modal.entity?.name} required maxLength={100}/></Form></Modal>}
 {modal?.kind==='house-members'&&<Modal title={`People in ${modal.entity.name}`} onClose={()=>setModal(null)}><Form submit="Save contacts" onSubmit={async()=>{await api(`/birdhouses/${modal.entity.id}/contacts`,{method:'PUT',body:{contact_ids:modal.ids}});reload();setModal(null);}}><div className="selection-list">{data.contacts.map(c=><label key={c.id}><input type="checkbox" checked={modal.ids.includes(c.id)} onChange={e=>setModal(m=>({...m,ids:e.target.checked?[...m.ids,c.id]:m.ids.filter(id=>id!==c.id)}))}/><span>{c.name}</span></label>)}</div></Form></Modal>}
 {modal?.kind==='import'&&<ImportReview birdhouses={data?.birdhouses||[]} initialHouse={house} modal={modal} onClose={()=>setModal(null)} onSaved={()=>{reload();setModal(null);notify('Contacts imported.');}}/>}
 {['delete-house','delete-contact','clear'].includes(modal?.kind)&&<Modal title={modal.kind==='clear'?'Remove all contacts?':`Delete ${modal.entity.name}?`} onClose={()=>setModal(null)}><p className="muted small-text">{modal.kind==='delete-house'?'Your contacts will be kept. Only this Birdhouse is removed.':'Your saved contact information is removed. Existing private conversations remain available.'}</p><Form submit="Delete" onSubmit={async()=>{await api(modal.kind==='clear'?'/contacts':modal.kind==='delete-house'?`/birdhouses/${modal.entity.id}`:`/contacts/${modal.entity.id}`,{method:'DELETE',body:modal.kind==='clear'?{confirm:true}:undefined});if(modal.kind==='delete-house')setHouse(null);reload();setModal(null);}}/></Modal>}
 </div>;
}
function Country({country,setCountry}){return <Field label="Phone country"><select value={country} onChange={e=>setCountry(e.target.value)}>{getCountries().map(c=><option key={c} value={c}>{new Intl.DisplayNames(['en'],{type:'region'}).of(c)} ({c})</option>)}</select></Field>;}
function ImportReview({modal,onClose,onSaved,birdhouses,initialHouse}){
 const [ids,setIds]=useState(modal.rows.map(row=>row.key));
 const [consent,setConsent]=useState(false);
 return <Modal title="Review contacts to upload" onClose={onClose}>
  <p className="info-banner">If you choose Upload selected contacts, Churp will upload the selected names and phone numbers to its servers. They’ll be saved in your personal Contacts so you can find people and choose recipients. You can deselect anyone or cancel.</p>
  <p className="muted small-text">{modal.rows.length} valid numbers found. {modal.total-modal.rows.length} entries skipped.</p>
  <Form submit="Upload selected contacts" disabled={!modal.rows.length}
   footer={<button className="button secondary" type="button" onClick={onClose}>Cancel</button>}
   onSubmit={async form=>{
    if(!ids.length)throw new Error('Choose at least one contact.');
    if(form.get('upload_consent')!=='on')throw new Error('Confirm that you agree to upload the selected contacts.');
    const contacts=modal.rows.filter(row=>ids.includes(row.key)).map(({name,phone})=>({name,phone}));
    await post('/contacts/import',{...housePayload(form),contacts});
    onSaved();
   }}>
   <HouseDestination birdhouses={birdhouses} initialHouse={initialHouse}/>
   <div className="selection-list">{modal.rows.map(row=><label key={row.key}>
    <input type="checkbox" checked={ids.includes(row.key)} onChange={event=>{
     const selected=event.target.checked;
     setIds(values=>selected?[...values,row.key]:values.filter(id=>id!==row.key));
     setConsent(false);
    }}/>
    <span><strong>{row.name}</strong><small>{row.phone}</small></span>
   </label>)}</div>
   <label className="checkbox-label"><input type="checkbox" name="upload_consent" required checked={consent} onChange={event=>setConsent(event.target.checked)}/> I agree to upload the selected names and phone numbers.</label>
  </Form>
 </Modal>;
}

function housePayload(form){return {birdhouse_id:form.get('birdhouse_id')==='new'?null:form.get('birdhouse_id')||null,new_birdhouse_name:form.get('new_birdhouse_name')||null};}
function HouseDestination({birdhouses,initialHouse,onChange}){const [value,setValue]=useState(initialHouse||'');return <><Field label="Add to Birdhouse"><select value={value} name="birdhouse_id" onChange={e=>{setValue(e.target.value);onChange?.(e.target.value);}}><option value="">All Contacts only</option>{birdhouses.map(b=><option value={b.id} key={b.id}>{b.name}</option>)}<option value="new">Create a new Birdhouse…</option></select></Field>{value==='new'&&<><Field label="New Birdhouse name" name="new_birdhouse_name" required maxLength={100}/></>}</>;}
function ContactEditor({entity,people,trees,country,setCountry,birdhouses,initialHouse,onSaved}){
 const [tree,setTree]=useState(''),[linked,setLinked]=useState(entity?.linked_user_id||''),[name,setName]=useState(entity?.name||'');
 const available=people.filter(p=>!tree||p.tree_ids?.includes(tree));
 return <Form submit="Save contact" onSubmit={async form=>{const payload={name,phone:form.get('phone'),birthday:form.get('birthday')||null,country,linked_user_id:linked||null,...(!entity?housePayload(form):{})};if(payload.birdhouse_id==='new')payload.birdhouse_id=null;await(entity?patch(`/contacts/${entity.id}`,payload):post('/contacts',payload));onSaved();}}>
 {entity&&<><p className="muted small-text">Phone numbers are linked to Churp members only when you choose a member. Protected accounts still require parent approval.</p><Field label="Filter members by Tree"><select value={tree} onChange={e=>setTree(e.target.value)}><option value="">All my Trees</option>{trees.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
 <Field label="Churp member (optional)" hint="Choose explicitly. Phone numbers are not automatically matched to accounts."><select name="linked_user_id" value={linked} onChange={e=>{setLinked(e.target.value);const p=people.find(p=>p.id===e.target.value);if(p&&(!name||name===people.find(p=>p.id===linked)?.name))setName(p.name);}}><option value="">Not linked</option>{linked&&!available.some(p=>p.id===linked)&&<option value={linked}>{people.find(p=>p.id===linked)?.name||entity?.name} (selected)</option>}{available.map(p=><option key={p.id} value={p.id} disabled={p.requires_parent_approval}>{p.name} (@{p.username}){p.requires_parent_approval?' · Parent approval needed':''}</option>)}</select></Field></>}
 <Field label="Name" name="name" value={name} onChange={e=>setName(e.target.value)} required maxLength={100}/><Country country={country} setCountry={setCountry}/><Field label="Phone number" name="phone" type="tel" required={!linked} defaultValue={entity?.phone||''} placeholder={linked?'Optional for a Churp contact':'Phone number'}/><Field label="Birthday" name="birthday" type="date" defaultValue={entity?.birthday||''} hint="Optional and visible only to you."/>{!entity&&<HouseDestination birdhouses={birdhouses} initialHouse={initialHouse}/>}</Form>;
}

function AddContactsDialog({onMessage,initialSource,data,people,trees,country,setCountry,initialHouse,onClose,onPreview,onSaved}){
 const [source,setSource]=useState(initialSource||'tree');
 return <Modal title="Add a contact" onClose={onClose}>
  <div className="contact-source-toggle" role="tablist" aria-label="Contact source">
   <button type="button" role="tab" aria-selected={source==='tree'} aria-controls="contacts-from-tree" onClick={()=>setSource('tree')}><NavigationArt kind="members"/>From Tree</button>
   <button type="button" role="tab" aria-selected={source==='phone'} aria-controls="contacts-from-phone" onClick={()=>setSource('phone')}><Smartphone size={21}/>From Phone</button>
  </div>
  <div id="contacts-from-tree" role="tabpanel" aria-label="From Tree" hidden={source!=='tree'}><TreeContactPicker onMessage={onMessage} data={data} people={people} trees={trees} initialHouse={initialHouse} onSaved={onSaved}/></div>
  <div id="contacts-from-phone" role="tabpanel" aria-label="From Phone" hidden={source!=='phone'}><PhoneContactPicker people={people} trees={trees} country={country} setCountry={setCountry} birdhouses={data.birdhouses} initialHouse={initialHouse} onPreview={onPreview} onSaved={onSaved}/></div>
 </Modal>;
}
function TreeContactPicker({onMessage,data,people,trees,initialHouse,onSaved}){
 const [tree,setTree]=useState(''),[search,setSearch]=useState(''),[selected,setSelected]=useState([]),[destination,setDestination]=useState(initialHouse||''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const saved=new Map(data.contacts.filter(c=>c.linked_user_id).map(c=>[c.linked_user_id,c.id]));
 const already=new Set([...saved].filter(([,cid])=>!destination||data.memberships.some(m=>m.birdhouse_id===destination&&m.contact_id===cid)).map(([id])=>id));
 useEffect(()=>{setSelected(ids=>ids.filter(id=>!already.has(id)&&people.some(p=>p.id===id&&!p.requires_parent_approval)));},[destination,data,people]);
 const rows=people.filter(p=>(!tree||p.tree_ids?.includes(tree))&&`${p.name} ${p.username}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())),available=rows.filter(p=>!p.requires_parent_approval&&!already.has(p.id));
 return <form className="form tree-contact-form" onSubmit={async e=>{e.preventDefault();if(busy||!selected.length)return;setBusy(true);setError('');try{const result=await post('/contacts/from-tree',{user_ids:selected,...housePayload(new FormData(e.currentTarget))});onSaved(result);}catch(e){setError(e.message);}finally{setBusy(false);}}}>
  <fieldset disabled={busy}><p className="muted small-text">Pick your people and add them together. Their names are filled in automatically; no phone numbers needed.</p>
   <Field label="Filter members by Tree"><select value={tree} onChange={e=>setTree(e.target.value)}><option value="">All my Trees</option>{trees.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
   <label className="personal-search"><Search size={18}/><input aria-label="Find Tree members" placeholder="Search names" value={search} onChange={e=>setSearch(e.target.value)}/></label>
   <div className="tree-contact-selection-actions"><button type="button" className="text-button" disabled={!available.length} onClick={()=>setSelected(ids=>[...new Set([...ids,...available.map(p=>p.id)])])}>Select all shown</button><button type="button" className="text-button" disabled={!selected.length} onClick={()=>setSelected([])}>Clear selection</button></div>
   <div className="tree-contact-list">{rows.map(p=>{
    const added=already.has(p.id),disabled=added||p.requires_parent_approval,chosen=selected.includes(p.id);
    return <label key={p.id} className={`tree-contact-choice ${chosen?'chosen':''} ${disabled?'unavailable':''}`}><input type="checkbox" className="tree-contact-checkbox" aria-label={`Add ${p.name}`} checked={chosen} disabled={disabled} onChange={e=>setSelected(ids=>e.target.checked?[...ids,p.id]:ids.filter(id=>id!==p.id))}/><Avatar name={p.name} id={p.avatar_id} portrait={p.avatar_style!=='photo'?p.avatar_choice||'blue':undefined} size={39}/><span className="tree-contact-name"><strong>{p.name}</strong><small>{p.requires_parent_approval?'Parent approval needed':`@${p.username}`}</small></span><button type="button" className="text-button" onClick={e=>{e.preventDefault();e.stopPropagation();onMessage?.(p.id);}}>Message</button><span className={`tree-contact-add ${chosen?'is-selected':''}`}>{added?<><Check size={15}/>Added</>:p.requires_parent_approval?'Protected':chosen?<><Check size={15}/>Selected</>:<><Plus size={15}/>Add</>}</span></label>;
   })}{!rows.length&&<p className="personal-empty">{people.length?'No matching Tree members.':'Join a Tree to find people you can add.'}</p>}</div>
   <HouseDestination birdhouses={data.birdhouses} initialHouse={initialHouse} onChange={setDestination}/>
  </fieldset>
  {error&&<p className="error-banner" role="alert">{error}</p>}
  <div className="form-footer tree-contact-footer"><span role="status">{selected.length} selected</span><button className="button primary" type="submit" disabled={busy||!selected.length}>{busy?'Adding…':`Add ${selected.length} ${selected.length===1?'contact':'contacts'}`}</button></div>
 </form>;
}
function PhoneContactPicker({people,trees,country,setCountry,birdhouses,initialHouse,onPreview,onSaved}){
 const [manual,setManual]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const supportsPicker=isNative()||typeof navigator.contacts?.select==='function';
 if(manual)return <div className="phone-contact-source"><button type="button" className="text-button" onClick={()=>setManual(false)}><ArrowLeft size={16}/>Back to phone options</button><h3>Add a phone contact</h3><ContactEditor people={people} trees={trees} country={country} setCountry={setCountry} birdhouses={birdhouses} initialHouse={initialHouse} onSaved={onSaved}/></div>;
 return <section className="phone-contact-source"><p className="muted small-text">Import only the people you choose. You’ll review the selection before any contacts are uploaded to Churp.</p><Country country={country} setCountry={setCountry}/>
  {supportsPicker?<button type="button" className="button primary phone-picker-button" disabled={busy} onClick={async()=>{setBusy(true);setError('');try{const contacts=isNative()?await pickPhoneContact():await navigator.contacts.select(['name','tel'],{multiple:true});if(contacts.length)onPreview(contacts.flatMap(c=>(c.tel||[]).map(phone=>({name:c.name?.[0]||'Phone contact',phone}))));}catch(e){if(e.name!=='AbortError')setError('Your phone contact picker could not open. Try a contact file or add someone manually.');}finally{setBusy(false);}}}><Smartphone size={18}/>{busy?'Opening contacts…':'Choose from phone contacts'}</button>:<p className="info-banner">This browser can’t open your phone’s address book directly. In your phone’s Contacts app, share or export the people you want as a vCard, then choose that file below.</p>}
  <label className="button secondary import-file"><Upload size={17}/>Choose CSV or vCard<input className="visually-hidden" type="file" accept=".csv,.vcf,text/csv,text/vcard" onChange={async e=>{const file=e.target.files[0];e.target.value='';setError('');try{if(!file)return;if(file.size>2*1024*1024)throw new Error('Choose a file smaller than 2 MB.');onPreview(importedRows(await file.text(),file.name));}catch(e){setError(e.message);}}}/></label>
  <p className="muted small-text">CSV files need name and phone columns. vCard (.vcf) files from your phone’s Contacts app are also supported.</p>
  {error&&<p className="error-banner" role="alert">{error}</p>}
  <button type="button" className="button secondary manual-contact-button" onClick={()=>{setError('');setManual(true);}}><Plus size={17}/>Add manually</button>
 </section>;
}

import SupportConversation,{isSupportConversation,supportConversationId,supportStatusLabel} from './SupportConversation';
import './support-conversation.css';
import ChatImage from './ChatImage';
import useConversationHistory from './useConversationHistory';
import { ComposerTools, ConversationHeader } from './ConversationControls';
import {ReportAction,BlockMessageAction} from './Reporting';
import PrivateConversationRow,{conversationUnread} from './PrivateConversationRow';
import MessageEditor from './MessageEditor';
import SharedLibrary from './SharedLibrary';
import {Bird,LandingNest} from './BirdJourney';
import MessageFocus from './MessageFocus';
import {isMobileMessagingDevice,messageEnterKey} from './message-keyboard';
import MessageReactions,{ReactionsProvider} from './MessageReactions';
import MessageText from './MessageText';
import {ScheduleButton} from './ScheduleControls';
import ScheduledMessages from './ScheduledMessages';
import React,{useEffect,useRef,useState} from 'react';
import {Plus,Send,Paperclip,ShieldCheck,MoreHorizontal,Pin,PinOff,ArrowUp,ArrowDown,Pencil,Trash2,CheckCheck,Ban} from 'lucide-react';
import {api,post,patch} from './api';
import {Avatar,Modal,formatTime} from './components';
import {NavigationArt} from './Contacts';
import {useEncryption} from './encryption/EncryptionGate';
import {sealPrivate,decryptPrivate,uploadEncrypted,attachmentUrl} from './encryption/client';
import UnreadEgg from './UnreadEgg';
import PhoneDrafts from './PhoneDrafts';
import ComposeMessage from './ComposeMessage';
export default function PrivateMessages({user,version,conversationId,onConversation,onEditContact,compose,onCompose,notify}){
 const [support,setSupport]=useState([]);
 const supportSelected=isSupportConversation(conversationId);
 const [readReceipt,setReadReceipt]=useState(null);
 const [loadedConversation,setLoadedConversation]=useState(null);
 const decryptedPage=useRef(new Map());
 const [sharedOpen,setSharedOpen]=useState(false),[editing,setEditing]=useState(null),[options,setOptions]=useState(null),[pinBusy,setPinBusy]=useState(false);
 const [channel,setChannel]=useState(new URLSearchParams(window.location.search).has('phone_texts')?'phone':'churp'),[phoneDraftId,setPhoneDraftId]=useState(null);
 useEffect(()=>{const url=new URL(window.location.href);if(channel==='phone')url.searchParams.set('phone_texts','1');else url.searchParams.delete('phone_texts');history.replaceState({},'',url);},[channel]);
 const {enabled}=useEncryption();const [list,setList]=useState([]),[messages,setMessages]=useState([]),[error,setError]=useState(''),[body,setBody]=useState(''),[files,setFiles]=useState([]),[busy,setBusy]=useState(false),[uploading,setUploading]=useState(false),[more,setMore]=useState(false),[revision,setRevision]=useState(0),[retry,setRetry]=useState(null);const textarea=useRef(),filePicker=useRef();
 const latest = messages.at(-1);
 const {viewport, history: historyContent, scrollHandlers, jumpToLatest, preservePositionOnPrepend} =
   useConversationHistory(channel === 'churp' ? conversationId : null, latest?.id, latest?.user_id === user.id);
 const refreshSupport=()=>api('/support/tickets').then(result=>setSupport(result.tickets)).catch(()=>{});
 useEffect(()=>{void refreshSupport();},[version,conversationId]);
 const refresh=()=>setRevision(n=>n+1),current=list.find(c=>c.id===conversationId);
 useEffect(()=>{let active=true;api('/private/conversations').then(r=>{if(active)setList(r.conversations);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[version,revision,conversationId]);
 useEffect(()=>{decryptedPage.current.clear();setLoadedConversation(null);setMessages([]);setMore(false);setReadReceipt(null);setEditing(null);setSharedOpen(false);setFiles([]);setBody('');setRetry(null);setError('');},[conversationId]);
 useEffect(()=>{
   if(!conversationId||supportSelected||!enabled)return;
   let active=true;
   (async()=>{
     try{
       const result=await api(`/private/conversations/${conversationId}/messages`);
       if(!active)return;
       const cached=decryptedPage.current;
       const rows=result.messages.map(message=>({message,key:JSON.stringify(message)}));
       const changed=rows.filter(({message,key})=>cached.get(message.id)?.key!==key);
       const decoded=await decryptPrivate(conversationId,changed.map(({message})=>message));
       if(!active)return;
       const updates=new Map(decoded.map(message=>[message.id,message]));
       const next=new Map();
       const plain=rows.map(({message,key})=>{
         const value=updates.get(message.id)||cached.get(message.id).value;
         if(!value.decryptionError)next.set(message.id,{key,value});
         return value;
       });
       decryptedPage.current=next;
       setReadReceipt({conversationId,token:result.unread_token});
       setMessages(old=>{
         const first=result.messages[0]?.id||0;
         return [...old.filter(message=>message.id<first),...plain];
       });
       setMore(result.more);setError('');setLoadedConversation(conversationId);
     }catch(error){
       if(!active)return;
       setError(error.message);setLoadedConversation(conversationId);
       if(error.status===403||error.status===404){
         decryptedPage.current.clear();setMessages([]);setMore(false);setReadReceipt(null);setSharedOpen(false);
       }
     }
   })();
   return()=>{active=false;};
 },[conversationId,version,revision,enabled]);
 useEffect(()=>{if(!conversationId||readReceipt?.conversationId!==conversationId)return;const mark=()=>{if(document.visibilityState!=='visible')return;post(`/private/conversations/${conversationId}/read`,{through:messages.at(-1)?.id||0,unread_token:readReceipt.token??null}).catch(()=>{});};mark();document.addEventListener('visibilitychange',mark);return()=>document.removeEventListener('visibilitychange',mark);},[conversationId,messages.at(-1)?.id,readReceipt?.conversationId,readReceipt?.token]);
 const loadingHistory=!!conversationId&&enabled&&loadedConversation!==conversationId;
 const blocked=current&&(current.blocked_low||current.blocked_high);
 async function attachFiles(event) {
   const selected = [...event.target.files];
   event.target.value = '';
   if (files.length + selected.length > 5) { setError('Choose up to five files.'); return; }
   setUploading(true);
   try {
     const added = await Promise.all(selected.map(uploadEncrypted));
     setFiles(value => [...value, ...added]);
     setRetry(null);
   } catch (error) { setError(error.message); }
   finally { setUploading(false); }
 }
 async function send(e){e.preventDefault();if(busy||uploading||(!body.trim()&&!files.length))return;setBusy(true);setError('');try{const sealed=retry||await sealPrivate(conversationId,body,files);setRetry(sealed);await post(`/private/conversations/${conversationId}/messages`,sealed);setRetry(null);setBody('');setFiles([]);refresh();}catch(e){if(e.status===409&&/keys changed/.test(e.message))setRetry(null);setError(e.message);}finally{setBusy(false);}}
 async function start(peer){try{const r=await post('/private/conversations',typeof peer==='string'?{user_id:peer}:peer);onConversation(r.conversation.id);refresh();}catch(e){setError(e.message);if(typeof peer!=='string')throw e;}}
 const selfChat=list.find(c=>c.user_low===c.user_high),others=list.filter(c=>c.user_low!==c.user_high),pinned=others.filter(c=>c.pin_position!=null).sort((a,b)=>a.pin_position-b.pin_position),unpinned=others.filter(c=>c.pin_position==null);
 const selectedOptions=list.find(c=>c.id===options);
 async function editContact(){
   if(pinBusy||!selectedOptions)return;
   setPinBusy(true);
   try{
     const {contact}=await post(`/private/conversations/${selectedOptions.id}/contact`);
     setOptions(null);onEditContact(contact);
   }catch(error){notify(error.message,true);}
   finally{setPinBusy(false);}
 }
 async function pinConversation(values){if(pinBusy||!selectedOptions)return;setPinBusy(true);try{await patch(`/private/conversations/${selectedOptions.id}/pin`,values);setOptions(null);refresh();}catch(e){setError(e.message);}finally{setPinBusy(false);}}
 async function changeRead(c,markUnread){try{if(markUnread&&conversationId===c.id)onConversation(null);await post(`/private/conversations/${c.id}/${markUnread?'unread':'read'}`,markUnread?{}:{through:Number.MAX_SAFE_INTEGER,unread_token:c.unread_token});setOptions(null);refresh();}catch(e){setError(e.message);}}
 async function blockConversation(c){if(pinBusy)return;setPinBusy(true);try{const mine=c.user_low===user.id?c.blocked_low:c.blocked_high;await patch(`/private/conversations/${c.id}/block`,{blocked:!mine});setOptions(null);refresh();}catch(e){setError(e.message);}finally{setPinBusy(false);}}
 const recent=[
   ...unpinned.map(chat=>({chat,at:Date.parse(chat.latest_message_at)||0,created:chat.created_at})),
   ...support.filter(ticket=>ticket.status==='closed').map(ticket=>({ticket,at:ticket.lastMessageAt??0,created:ticket.createdAt})),
 ].sort((a,b)=>b.at-a.at||b.created-a.created);
 const openSupport=support.filter(ticket=>ticket.status!=='closed').sort((a,b)=>
   (b.lastMessageAt??b.createdAt)-(a.lastMessageAt??a.createdAt)||b.number-a.number);
 function supportRow(ticket){return <button key={`support-${ticket.id}`} type="button" className="support-list-row"
   aria-current={conversationId===supportConversationId(ticket.id)?'page':undefined} onClick={()=>onConversation(supportConversationId(ticket.id))}>
   <span><strong>Churp Support #{ticket.number}</strong><small>{ticket.subject}</small></span>
   <small>{ticket.unread>0?`${ticket.unread} unread · `:''}{supportStatusLabel(ticket.status)}</small>
 </button>;}
 function conversationRow(c){return <PrivateConversationRow key={c.id} conversation={c} selected={c.id===conversationId} onOpen={onConversation} onOptions={setOptions} onUnread={c=>changeRead(c,true)}/>;}

 async function deleteMessage(m){await api(`/private/messages/${m.id}`,{method:'DELETE'});refresh();}
 if(channel==='phone'&&!supportSelected)return <PhoneDrafts version={version} initialId={phoneDraftId} onOpened={()=>setPhoneDraftId(null)} onBack={()=>setChannel('churp')} onNew={()=>{setChannel('churp');onCompose({kind:'individual',phone:true});}}/>;
 return <ReactionsProvider key={conversationId||'none'} channel="private" messages={messages} user={user} version={`${version}:${revision}`} canReact={!!enabled&&!blocked&&!current?.inactive&&!current?.parent_blocked&&!current?.approval_required}><div className={`private-page ${conversationId?'private-open':''}`}>
 <section className="private-list"><div className="personal-heading"><div><span className="eyebrow">JUST BETWEEN YOU</span><h1>Messages</h1><p>Private, one-to-one conversations.</p>{!user.family?.protected&&<button className="text-button" aria-label="Phone drafts" onClick={()=>{setPhoneDraftId(null);setChannel('phone');}}>Phone drafts</button>}</div><NavigationArt kind="messages"/></div>
 <button type="button" className={`private-row private-self-notes ${selfChat?.id===conversationId?'selected':''}`} aria-label="Open Notes to self" onClick={async()=>{if(selfChat)onConversation(selfChat.id);else try{await start({self:true});}catch{}}}><Avatar name={user.name} id={user.avatar_id} portrait={user.avatar_style!=='photo'?user.avatar_choice:undefined}/><span className="private-row-copy"><strong>Notes to self</strong><small>{user.family?.protected?'Notes and reminders · parent-supervised':'Your notes, uploads and reminders'}</small></span>{!!selfChat?.unread&&<span className="private-count">{selfChat.unread}</span>}</button>
 <button className="button primary private-compose" onClick={()=>onCompose({kind:'menu'})}><Plus size={18}/>Compose</button>
 <section className="private-chat-section" aria-label="Pinned conversations"><h2><Pin size={14}/>Pinned</h2>{pinned.map(conversationRow)}{!pinned.length&&<p className="small-text muted private-pin-hint">Pin a chat from its options to keep it here.</p>}</section>
 <section className="private-chat-section" aria-label="Other conversations"><h2>Conversations</h2>{openSupport.map(supportRow)}
   {recent.map(({chat,ticket})=>ticket?supportRow(ticket):conversationRow(chat))}{!others.length&&!support.length&&<div className="personal-empty"><NavigationArt kind="messages"/><p>Your private conversations will appear here.</p></div>}</section></section>
 {supportSelected&&<SupportConversation key={conversationId} conversationId={conversationId} version={version} onBack={()=>onConversation(null)} onRead={refreshSupport}/>}
 {conversationId&&!supportSelected&&<section className="private-chat">
 <ConversationHeader key={conversationId} name={current?.user_low===current?.user_high&&current?'Notes to self':current?.name||'Private conversation'}
   backLabel="Back to private conversations" onBack={()=>onConversation(null)} sharedItems={<button type="button" className="chat-landing-nest" aria-label="Open shared items" onClick={()=>setSharedOpen(true)}><span className="landing-nest-scene"><Bird className="resident-bird" birdId={user.bird_id}/><LandingNest/></span></button>}>
   {close => <div className="chat-header-actions">
     {current&&current.user_low!==current.user_high&&<button type="button" className="icon-button" aria-label="Conversation options" onClick={()=>{close();setOptions(current.id);}}><MoreHorizontal size={21}/></button>}
     <button type="button" className="icon-button" aria-label="Jump to latest message" onClick={()=>{close();jumpToLatest();}}><ArrowDown size={17}/></button>
   </div>}
 </ConversationHeader>
 <div className="private-chat-notices">
 {!current?.inactive&&current?.approval_required&&current?.can_introduce&&<p className="info-banner">Your first message goes to the linked parents for review. The other participant receives it only after approval. Youth-to-youth conversations need a parent from each family.</p>}{current?.supervised&&<p className="info-banner private-supervision"><ShieldCheck size={17}/>Parent-supervised: parents linked to either youth account can read messages and attachments in this conversation.</p>}
 {error&&<p className="error-banner" role="alert">{error}<button className="text-button" onClick={refresh}>Retry</button></p>}
 </div>
 <div className="private-messages" ref={viewport} tabIndex={0} {...scrollHandlers}>
 <div className="private-history" ref={historyContent}>
 {more&&<button className="text-button" onClick={async()=>{try{const r=await api(`/private/conversations/${conversationId}/messages?before=${messages[0].id}`),plain=await decryptPrivate(conversationId,r.messages);preservePositionOnPrepend();setMessages(m=>[...plain.filter(message=>!m.some(existing=>existing.id===message.id)),...m]);setMore(r.more);}catch(e){setError(e.message);}}}>Load earlier messages</button>}{loadingHistory&&<p className="private-history-loading muted" role="status">Loading conversation…</p>}{!loadingHistory&&!error&&!messages.length&&<div className="personal-empty"><NavigationArt kind="messages"/><p>{current?.supervised?'This conversation is also readable by linked parents.':current?.user_low===current?.user_high?'A place for your notes, uploads and reminders.':`This conversation is shared only with you and ${current?.name||'the other participant'}.`}</p></div>}{messages.map(m=><PrivateMessage key={m.id} message={m} user={user} supervised={current?.supervised} pending={current?.approval_required} canEdit={!!enabled&&!blocked&&!current?.inactive&&!current?.parent_blocked&&!current?.approval_required} onEdit={setEditing} onDelete={deleteMessage} notify={notify}/>)}
 </div>
 <ScheduledMessages channel="private" targetId={conversationId} version={`${version}:${revision}`} enabled={enabled} onRefresh={refresh}/></div>
 <div className="private-chat-bottom">{!enabled?<p className="info-banner">Private chats need encrypted messaging enabled.</p>:current?.inactive?<p className="info-banner">This account has been deleted. Existing messages remain available.</p>:current?.parent_blocked?<p className="info-banner">A linked parent has blocked this conversation.</p>:current?.approval_required&&!current?.can_introduce?<p className="info-banner">The first message is with the linked parents for review. No further messages can be sent until the required parents approve. Parents can review it in Your corner → Family & youth protection.</p>:blocked?<p className="info-banner">This conversation is blocked. Earlier messages remain available.</p>:<form className="private-composer compact-composer" onSubmit={send}>
   {!!files.length&&<div className="private-pending">{files.map(f=><span key={f.id}>{f.name}<button type="button" aria-label={`Remove ${f.name}`} disabled={busy} onClick={()=>{setFiles(v=>v.filter(x=>x.id!==f.id));setRetry(null);}}>×</button></span>)}</div>}
   {uploading && <p className="small-text muted" role="status">Encrypting attachments…</p>}
   <div className="compact-composer-row">
     <ComposerTools label="Add to private chat" disabled={busy||uploading}>{close => <>
       <button type="button" onClick={() => { close(); filePicker.current.click(); }}><Paperclip size={19}/>Attach private files</button>
       <ScheduleButton menu onOpen={close} disabled={busy||uploading||(!body.trim()&&!files.length)} prepare={async()=>({entries:[{channel:'private',target_id:conversationId,request:await sealPrivate(conversationId,body,files)}],draft:{body,attachments:files,labels:[current?.name||'Private conversation']}})} onScheduled={()=>{setRetry(null);setBody('');setFiles([]);refresh();notify('Private message scheduled.');}}/>
     </>}</ComposerTools>
     <textarea ref={textarea} inputMode="text" enterKeyHint={isMobileMessagingDevice()?'enter':'send'} onKeyDown={event=>messageEnterKey(event,{disabled:busy||uploading||(!body.trim()&&!files.length),onSend:()=>event.currentTarget.form.requestSubmit()})} aria-label="Write a private message" placeholder="A little hello…" value={body} onChange={e=>{setBody(e.target.value);setRetry(null);}} maxLength={10000} rows={1} readOnly={busy}/>
     <div className="compact-input-actions">
       <button className="send-button" type="submit" aria-label="Send private message" aria-busy={busy} onMouseDown={event=>{if(document.activeElement===textarea.current)event.preventDefault();}} disabled={busy||uploading||(!body.trim()&&!files.length)}><Send size={16}/></button>
     </div>
   </div>
   <input ref={filePicker} aria-label="Private file picker" type="file" hidden multiple disabled={busy||uploading} onChange={attachFiles}/>
 </form>}</div>
 </section>}
 {!conversationId&&error&&<p className="error-banner" role="alert">{error}</p>}
 {compose?.kind==='menu'&&<Modal title="Start a conversation" onClose={()=>onCompose(null)}><div className="compose-options"><button onClick={()=>onCompose({kind:'single'})}><NavigationArt kind="messages"/><strong>New Message</strong><small>One person, one private conversation.</small></button><button onClick={()=>onCompose({kind:'individual'})}><NavigationArt kind="broadcast"/><strong>Send Many Individually</strong><small>Write once. Send a separate private message to each person.</small></button></div></Modal>}
 {editing&&<MessageEditor privateChat message={editing} onClose={()=>setEditing(null)} onSaved={refresh}/>}
 {selectedOptions&&<Modal title="Conversation options" subtitle={selectedOptions.name} onClose={()=>{if(!pinBusy)setOptions(null);}}><div className="nest-option-actions"><button className="button secondary" disabled={pinBusy} onClick={()=>pinConversation({pinned:selectedOptions.pin_position==null})}>{selectedOptions.pin_position==null?<Pin size={18}/>:<PinOff size={18}/>} {selectedOptions.pin_position==null?'Pin conversation':'Unpin conversation'}</button>{selectedOptions.pin_position!=null&&<div className="pin-position-controls"><button disabled={pinBusy||pinned[0]?.id===selectedOptions.id} onClick={()=>pinConversation({pin_position:Math.max(0,pinned.findIndex(c=>c.id===selectedOptions.id)-1)})}><ArrowUp size={18}/>Move up</button><button disabled={pinBusy||pinned.at(-1)?.id===selectedOptions.id} onClick={()=>pinConversation({pin_position:pinned.findIndex(c=>c.id===selectedOptions.id)+1})}><ArrowDown size={18}/>Move down</button></div>}<button type="button" className="button secondary" disabled={pinBusy} onClick={()=>changeRead(selectedOptions,!conversationUnread(selectedOptions))}><CheckCheck size={18}/>{conversationUnread(selectedOptions)?'Mark as read':'Mark as unread'}</button>{!selectedOptions.inactive&&selectedOptions.user_low!==selectedOptions.user_high&&
 <button type="button" className="button secondary" disabled={pinBusy} onClick={editContact}><Pencil size={18}/>Edit Contact</button>}<button type="button" className="button secondary danger" disabled={pinBusy} onClick={()=>blockConversation(selectedOptions)}><Ban size={18}/>{(selectedOptions.user_low===user.id?selectedOptions.blocked_low:selectedOptions.blocked_high)?'Unblock sender':'Block sender'}</button>{selectedOptions.parent_blocked&&<p className="small-text muted">A linked parent's block is managed in Family & youth protection.</p>}</div></Modal>}
 {sharedOpen&&conversationId&&<SharedLibrary key={conversationId} conversationId={conversationId} group={{id:conversationId,name:current?.user_low===current?.user_high?'Notes to self':current?.name}} user={user} version={`${version}:${revision}`} onClose={()=>setSharedOpen(false)}/>}
 {['single','individual'].includes(compose?.kind)&&<ComposeMessage user={user} phoneFirst={compose.phone} onPhoneDraft={id=>{setPhoneDraftId(id);onCompose(null);setChannel('phone');}} source={compose.source} single={compose.kind==='single'} onClose={()=>onCompose(null)} onStart={async id=>{await start(id);onCompose(null);}} onDone={refresh}/>}
 </div></ReactionsProvider>;
}
export function PrivateAttachment({file}){const [url,setUrl]=useState(null),[error,setError]=useState('');useEffect(()=>{let active=true,loaded;attachmentUrl(file).then(u=>{loaded=u;if(active)setUrl(u);else URL.revokeObjectURL(u);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;if(loaded)URL.revokeObjectURL(loaded);};},[file.id,file.sha256]);return error?<span role="alert">{error}</span>:url?(file.mime.startsWith('image/')?<ChatImage className="private-attachment" src={url} name={file.name}/>:<a className="private-attachment" href={url} download={file.name}>{file.name}</a>):<span>Unlocking attachment…</span>;}

function PrivateMessage({message:m,user,supervised,pending,canEdit,onEdit,onDelete,notify}){
 const [confirmDelete,setConfirmDelete]=useState(false),[deleting,setDeleting]=useState(false),own=m.user_id===user.id;
 const actions=close=>own&&!m.deleted&&!m.removed&&(confirmDelete?<div className="inline-confirm"><span>Delete this message?</span><button type="button" disabled={deleting} onClick={async()=>{setDeleting(true);try{await onDelete(m);close();}catch(e){notify(e.message,true);}finally{setDeleting(false);}}}>Delete</button><button type="button" disabled={deleting} onClick={()=>setConfirmDelete(false)}>Cancel</button></div>:<div className="message-actions">{canEdit&&<button type="button" aria-label="Edit message" onClick={()=>{close();onEdit(m);}}><Pencil size={16}/>Edit</button>}<button type="button" className="delete-message" aria-label="Delete message" onClick={()=>setConfirmDelete(true)}><Trash2 size={16}/>Delete message</button></div>);
 return <MessageFocus disabled={!!m.decryptionError||!!m.removed||!!m.deleted} copyText={m.body} actions={close=><>{actions(close)}{!own&&!m.deleted&&!m.removed&&<><ReportAction message={m} channel="private" close={close}/><BlockMessageAction message={m} channel="private" close={close} notify={notify}/></>}</>} onClose={()=>setConfirmDelete(false)} reactions={close=><MessageReactions message={m} mode="controls" onChoose={close} onError={error=>notify(error.message,true)}/>}>
 {shortcut=><div className={`private-message-item ${own?'own':''}`}><article className={`private-bubble ${own?'own':''} ${m.deleted?'deleted':''}`}><p><MessageText text={m.body}/></p>{m.files.map(f=><PrivateAttachment key={f.id} file={f}/>)}{!!m.intro&&pending&&!m.deleted&&<small>Awaiting parent approval</small>}<small>{formatTime(m.created_at)}{m.edited_at&&!m.deleted&&' · edited'} · {supervised?'Parent-supervised':m.self_encrypted?'E2EE':'Encrypted'}</small></article><div className="message-reaction-footer">{!m.removed&&!m.deleted&&<MessageReactions message={m}/>} {shortcut}</div></div>}</MessageFocus>;
}

import React,{useEffect,useState} from 'react';
import {Paperclip,Send,X} from 'lucide-react';
import {api,post} from './api';
import {backendFetch} from './native/runtime';
import ChatImage from './ChatImage';
import {Field,Form,Modal} from './components';
import {ConversationHeader} from './ConversationControls';
import useConversationHistory from './useConversationHistory';

export const supportConversationId=id=>id?`support:${id}`:'support';
export const isSupportConversation=id=>id==='support'||(typeof id==='string'&&id.startsWith('support:'));
export const supportStatusLabel=status=>({open:'Open',needs_reply:'Needs reply',in_progress:'In progress',waiting_on_user:'Waiting on user',closed:'Closed'})[status]||status;

const imageAccept='image/png,image/jpeg,image/webp,image/gif';

function supportPayload(fields,file){
  if(!file)return fields;
  const form=new FormData();
  for(const [key,value] of Object.entries(fields))if(value!=null)form.set(key,value);
  form.set('image',file);
  return form;
}

export function SupportImage({id,admin=false}){
  const [src,setSrc]=useState(null),[error,setError]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    let url;
    backendFetch(`/api/${admin?'admin/':''}support/images/${encodeURIComponent(id)}`,{signal:controller.signal})
      .then(response=>{if(!response.ok)throw new Error('Could not load image.');return response.blob();})
      .then(blob=>{if(!controller.signal.aborted){url=URL.createObjectURL(blob);setSrc(url);}})
      .catch(()=>{if(!controller.signal.aborted)setError(true);});
    return()=>{controller.abort();if(url)URL.revokeObjectURL(url);};
  },[id,admin]);
  return error?<p role="status">Image unavailable.</p>:src?<ChatImage src={src} name="Support attachment" className="support-image"/>:<p role="status">Loading image…</p>;
}

export default function SupportConversation({conversationId,version,onBack,onRead}){
  const [messages,setMessages]=useState([]),[body,setBody]=useState(''),[more,setMore]=useState(false);
  const [error,setError]=useState(null),[loading,setLoading]=useState(true),[sending,setSending]=useState(false);
  const [ticket,setTicket]=useState(null),[file,setFile]=useState(null);
  const endpoint=conversationId==='support'?'/support':`/support/tickets/${encodeURIComponent(conversationId.slice(8))}`;
  const latest=messages.at(-1);
  const {viewport,history,scrollHandlers,preservePositionOnPrepend,jumpToLatest}=useConversationHistory(conversationId,latest?.id,latest?.sender==='user');
  useEffect(()=>{
    let active=true;
    api(`${endpoint}/messages`).then(result=>{
      if(!active)return;
      setTicket(result.ticketInfo??null);
      setMessages(previous=>{const first=result.messages[0]?.id??0;return [...previous.filter(row=>row.id<first),...result.messages];});
      setMore(previous=>result.more&&(!messages.length||previous));
      setError(null);
    }).catch(err=>{if(active)setError(err.message);}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[version,endpoint]);
  useEffect(()=>{
    if(!latest)return;
    const read=()=>{
      if(document.visibilityState==='visible')post(`${endpoint}/read`,{through:latest.id}).then(()=>onRead?.()).catch(()=>{});
    };
    read();document.addEventListener('visibilitychange',read);
    return()=>document.removeEventListener('visibilitychange',read);
  },[latest?.id,endpoint]);
  async function earlier(){
    try{
      const result=await api(`${endpoint}/messages?before=${messages[0].id}`);
      preservePositionOnPrepend();setMessages(previous=>[...result.messages,...previous]);
      setMore(result.more);
    }catch(err){setError(err.message);}
  }
  async function send(event){
    event.preventDefault();
    if(sending||(!body.trim()&&!file))return;
    setSending(true);setError(null);
    try{
      const {message}=await post(`${endpoint}/messages`,supportPayload({body},file));
      setMessages(previous=>previous.some(row=>row.id===message.id)?previous:[...previous,message]);
      setBody('');setFile(null);onRead?.();
    }catch(err){setError(err.message);}
    finally{setSending(false);}
  }
  return <section className="private-chat churp-support-chat">
    <ConversationHeader name={ticket?`Churp Support #${ticket.number}`:"Churp Support"} backLabel="Back to conversations" onBack={onBack}>
      {close=><button type="button" onClick={()=>{close();jumpToLatest();}}>Jump to latest</button>}
    </ConversationHeader>
    <div className="private-chat-notices"><p className="info-banner">{ticket&&<strong>{ticket.subject} · {supportStatusLabel(ticket.status)}. </strong>}This conversation is shared with the Churp Support team.</p>
      {error&&<p role="alert" className="error-banner">{error}</p>}</div>
    <div className="private-messages" ref={viewport} {...scrollHandlers}>
      <div className="private-history" ref={history}>
        {more&&messages.length>0&&<button type="button" className="text-button" onClick={earlier}>Load earlier messages</button>}
        {loading&&<p role="status">Loading conversation…</p>}
        {!loading&&!messages.length&&<p className="muted">How can we help?</p>}
        {messages.map(message=><div key={message.id} className={`support-chat-message ${message.sender==='user'?'own':''}`}>
          <small>{message.sender==='user'?'You':'Churp Support'}</small>{message.body&&<p>{message.body}</p>}{message.imageId&&<SupportImage id={message.imageId}/>}
        </div>)}
      </div>
    </div>
    <div className="private-chat-bottom support-composer-wrap">
      {file&&<div className="support-image-draft"><span>{file.name}</span><button type="button" className="icon-button" disabled={sending}
        aria-label="Remove attached image" onClick={()=>setFile(null)}><X size={16}/></button></div>}
      <form className="support-composer" onSubmit={send}>
        <label className="support-image-picker">
          <input className="visually-hidden" type="file" accept={imageAccept} aria-label="Attach an image" disabled={sending}
            onChange={event=>{const selected=event.target.files?.[0];event.target.value='';if(selected)setFile(selected);}}/>
          <Paperclip size={18} aria-hidden="true"/>
        </label>
        <textarea aria-label="Message Churp Support" placeholder="Message Churp Support…" rows={1} maxLength={4000} value={body}
          onChange={event=>setBody(event.target.value)}/>
        <button type="submit" className="button primary" disabled={sending||(!body.trim()&&!file)}><Send size={16}/> Send</button>
      </form>
    </div>
  </section>;
}

export function NewSupportTicket({trees,onClose,onCreated}){
  const [file,setFile]=useState(null);
  return <Modal title="Message support" subtitle="Churp assigns a ticket number when you send your message." onClose={onClose}>
    <Form submit="Send to Churp Support" onSubmit={async fields=>{
      const result=await post('/support/tickets',supportPayload({subject:fields.get('subject'),treeId:fields.get('tree')||null,body:fields.get('message')},file));
      onCreated(result.ticket);
    }}>
      <Field label="Subject" name="subject" required maxLength={120}/>
      <Field label="Tree (optional)"><select name="tree"><option value="">No Tree selected</option>
        {trees.map(tree=><option key={tree.id} value={tree.id}>{tree.name}</option>)}
      </select></Field>
      <Field label="Message"><textarea name="message" required={!file} rows={5} maxLength={4000}/></Field>
      <Field label="Image or screenshot (optional)" name="support_image" type="file" accept={imageAccept}
        onChange={event=>setFile(event.target.files?.[0]??null)} hint="PNG, JPEG, WebP, or GIF up to 5 MB."/>
    </Form>
  </Modal>;
}

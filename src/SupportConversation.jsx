import React,{useEffect,useState} from 'react';
import {Send} from 'lucide-react';
import {api,post} from './api';
import {Field,Form,Modal} from './components';
import {ConversationHeader} from './ConversationControls';
import useConversationHistory from './useConversationHistory';

export const supportConversationId=id=>id?`support:${id}`:'support';
export const isSupportConversation=id=>id==='support'||(typeof id==='string'&&id.startsWith('support:'));
export const supportStatusLabel=status=>({open:'Open',needs_reply:'Needs reply',in_progress:'In progress',waiting_on_user:'Waiting on user',closed:'Closed'})[status]||status;

export default function SupportConversation({conversationId,version,onBack,onRead}){
  const [messages,setMessages]=useState([]),[body,setBody]=useState(''),[more,setMore]=useState(false);
  const [error,setError]=useState(null),[loading,setLoading]=useState(true),[sending,setSending]=useState(false);
  const [ticket,setTicket]=useState(null);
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
    if(sending||!body.trim())return;
    setSending(true);setError(null);
    try{
      const {message}=await post(`${endpoint}/messages`,{body});
      setMessages(previous=>previous.some(row=>row.id===message.id)?previous:[...previous,message]);
      setBody('');onRead?.();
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
          <small>{message.sender==='user'?'You':'Churp Support'}</small><p>{message.body}</p>
        </div>)}
      </div>
    </div>
    <form className="private-chat-bottom support-composer" onSubmit={send}>
      <textarea aria-label="Message Churp Support" placeholder="Message Churp Support…" rows={1} maxLength={4000} value={body}
        onChange={event=>setBody(event.target.value)}/>
      <button type="submit" className="button primary" disabled={sending||!body.trim()}><Send size={16}/> Send</button>
    </form>
  </section>;
}

export function NewSupportTicket({trees,onClose,onCreated}){
  return <Modal title="Message support" subtitle="Churp assigns a ticket number when you send your message." onClose={onClose}>
    <Form submit="Send to Churp Support" onSubmit={async fields=>{
      const result=await post('/support/tickets',{subject:fields.get('subject'),treeId:fields.get('tree')||null,body:fields.get('message')});
      onCreated(result.ticket);
    }}>
      <Field label="Subject" name="subject" required maxLength={120}/>
      <Field label="Tree (optional)"><select name="tree"><option value="">No Tree selected</option>
        {trees.map(tree=><option key={tree.id} value={tree.id}>{tree.name}</option>)}
      </select></Field>
      <Field label="Message"><textarea name="message" required rows={5} maxLength={4000}/></Field>
    </Form>
  </Modal>;
}

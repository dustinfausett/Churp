import React,{useEffect,useState} from 'react';
import {Send} from 'lucide-react';
import {api,post} from './api';
import {ConversationHeader} from './ConversationControls';
import useConversationHistory from './useConversationHistory';

export const supportConversationId='support';

export default function SupportConversation({version,onBack,onRead}){
  const [messages,setMessages]=useState([]),[body,setBody]=useState(''),[more,setMore]=useState(false);
  const [error,setError]=useState(null),[loading,setLoading]=useState(true),[sending,setSending]=useState(false);
  const latest=messages.at(-1);
  const {viewport,history,scrollHandlers,preservePositionOnPrepend,jumpToLatest}=useConversationHistory('support',latest?.id,latest?.sender==='user');
  useEffect(()=>{
    let active=true;
    api('/support/messages').then(result=>{
      if(!active)return;
      setMessages(previous=>{const first=result.messages[0]?.id??0;return [...previous.filter(row=>row.id<first),...result.messages];});
      setMore(previous=>result.more&&(!messages.length||previous));
      setError(null);
    }).catch(err=>{if(active)setError(err.message);}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[version]);
  useEffect(()=>{
    if(!latest)return;
    const read=()=>{
      if(document.visibilityState==='visible')post('/support/read',{through:latest.id}).then(()=>onRead?.()).catch(()=>{});
    };
    read();document.addEventListener('visibilitychange',read);
    return()=>document.removeEventListener('visibilitychange',read);
  },[latest?.id]);
  async function earlier(){
    try{
      const result=await api(`/support/messages?before=${messages[0].id}`);
      preservePositionOnPrepend();setMessages(previous=>[...result.messages,...previous]);
      setMore(result.more);
    }catch(err){setError(err.message);}
  }
  async function send(event){
    event.preventDefault();
    if(sending||!body.trim())return;
    setSending(true);setError(null);
    try{
      const {message}=await post('/support/messages',{body});
      setMessages(previous=>previous.some(row=>row.id===message.id)?previous:[...previous,message]);
      setBody('');
    }catch(err){setError(err.message);}
    finally{setSending(false);}
  }
  return <section className="private-chat churp-support-chat">
    <ConversationHeader name="Churp Support" backLabel="Back to conversations" onBack={onBack}>
      {close=><button type="button" onClick={()=>{close();jumpToLatest();}}>Jump to latest</button>}
    </ConversationHeader>
    <div className="private-chat-notices"><p className="info-banner">This conversation is shared with the Churp Support team.</p>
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

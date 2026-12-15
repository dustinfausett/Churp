import React,{useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';

export default function AdminRowOptions({name,open,onToggle,onClose,children,triggerLabel='Options'}){
  const trigger=useRef(null),popup=useRef(null),id=useId();
  const [position,setPosition]=useState(null);
  function toggle(){
    if(!open){
      const box=trigger.current.getBoundingClientRect();
      setPosition({left:Math.max(8,Math.min(box.right-160,window.innerWidth-168)),
        top:box.bottom+4,above:box.bottom+100>window.innerHeight,aboveTop:box.top-4});
    }
    onToggle();
  }
  useEffect(()=>{
    if(!open)return;
    function outside(event){
      if(!trigger.current?.contains(event.target)&&!popup.current?.contains(event.target))onClose();
    }
    function key(event){
      if(event.key==='Escape'){onClose();trigger.current?.focus();}
    }
    function reposition(){onClose();}
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',key);
    window.addEventListener('resize',reposition);
    window.addEventListener('scroll',reposition,true);
    return()=>{
      document.removeEventListener('pointerdown',outside);
      document.removeEventListener('keydown',key);
      window.removeEventListener('resize',reposition);
      window.removeEventListener('scroll',reposition,true);
    };
  },[open,onClose]);
  useEffect(()=>{if(open)popup.current?.querySelector('button')?.focus({preventScroll:true});},[open]);
  return <>
    <button ref={trigger} type="button" aria-expanded={open} aria-controls={open?id:undefined}
      aria-label={`Options for ${name}`} onClick={toggle}>{triggerLabel}</button>
    {open&&position&&createPortal(<div ref={popup} id={id} className="admin-user-options"
      style={{left:position.left,top:position.above?position.aboveTop:position.top,transform:position.above?'translateY(-100%)':undefined}}
      onBlur={event=>{if(event.relatedTarget&&!popup.current?.contains(event.relatedTarget)&&event.relatedTarget!==trigger.current)onClose();}}>
      {children}
    </div>,document.body)}
  </>;
}


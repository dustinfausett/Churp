import {useEffect,useState} from 'react';
import {isNative} from './native/runtime';
import {isMobileMessagingDevice} from './message-keyboard';
// Browser chrome can resize the viewport too. Only a substantial reduction
// while editing (or while an already-open keyboard closes) counts as a keyboard.
export function keyboardIsOpen({mobile,editing,baseline,height,scale=1,previous=false}){
 return mobile&&scale<=1.1&&(editing||previous)&&baseline-height>Math.max(120,baseline*.18);
}
const textInput=element=>element?.tagName==='TEXTAREA'||element?.isContentEditable||element?.tagName==='INPUT'&&!['button','submit','reset','checkbox','radio','range','color','file','hidden','date','time','datetime-local'].includes(element.type);
export default function useMobileKeyboard(){
 const [layout,setLayout]=useState({composing:false,height:0,top:0});
 useEffect(()=>{
  if(!isMobileMessagingDevice())return;
  const viewport=window.visualViewport,nativeApp=isNative();let baseline=Math.max(window.innerHeight,viewport?.height||0),open=false,frame,nativeOpen=false;
  function measure(){const height=viewport?.height||window.innerHeight,editing=!!textInput(document.activeElement),scale=viewport?.scale||1;if(!open&&!editing)baseline=Math.max(baseline,window.innerHeight,height);open=nativeApp ? nativeOpen : keyboardIsOpen({mobile:true,editing,baseline,height,scale,previous:open});setLayout({composing:open&&document.activeElement?.matches('.composer textarea, .private-composer textarea'),height,top:viewport?.offsetTop||0});}
  const update=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(measure);},rotate=()=>{baseline=Math.max(window.innerHeight,viewport?.height||0);update();};
  const resume=()=>{if(!textInput(document.activeElement))nativeOpen=false;update();};window.addEventListener('churp-native-resume',resume);
  const native=event=>{nativeOpen=!!event.detail.open;update();};window.addEventListener('churp-native-keyboard',native);
  document.addEventListener('focusin',update);document.addEventListener('focusout',update);window.addEventListener('resize',update);window.addEventListener('orientationchange',rotate);viewport?.addEventListener('resize',update);viewport?.addEventListener('scroll',update);measure();
  return()=>{window.removeEventListener('churp-native-resume',resume);window.removeEventListener('churp-native-keyboard',native);cancelAnimationFrame(frame);document.removeEventListener('focusin',update);document.removeEventListener('focusout',update);window.removeEventListener('resize',update);window.removeEventListener('orientationchange',rotate);viewport?.removeEventListener('resize',update);viewport?.removeEventListener('scroll',update);};
 },[]);
 return layout;
}

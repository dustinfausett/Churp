import React, { useEffect, useId, useRef, useState } from 'react';
import { getBird } from '../shared/birds';
import { birdFrame } from './birdArtwork';

export const NEST_MOTION = { press:220, slide:1400, flight:2400 };
// Display the approved artwork itself. Clip the perch/landing supports away from
// moving poses in SVG, preserving the original PNG and its transparent edges.
// A future skin can supply a different sheet and corresponding frame definitions.
export const defaultBirdSkin = {
  src:'/brand/previews/churp-bird-poses.webp',
  frames:{
    perched:{x:0,y:0,dx:0,dy:0,clip:'M0 0H390V250H367L363 285L353 330L337 369L321 398H330V411Q331 428 318 437L278 437L267 418H262V433Q263 448 249 448H216Q198 445 198 428V403H0Z'},
    takeoff:{x:512,y:0,dx:-45,dy:34,clip:'M0 0H512V416H0Z'},
    up:{x:1024,y:0,dx:-30,dy:18},
    down:{x:0,y:512,dx:-35,dy:20},
    glide:{x:512,y:512,dx:-40,dy:20},
    landing:{x:1024,y:512,dx:-40,dy:20,clip:'M0 0H512V302H383V326H348V356H207V326H179V302H0Z'},
  },
};

function Artwork({ frame, src, className='', pose }) {
  const id=useId();
  return <svg className={className} viewBox="0 0 512 512" fill="none" aria-hidden="true" data-bird-pose={pose}>
    <defs><clipPath id={id}>{frame.clip ? <path d={frame.clip}/> : <rect width="512" height="512"/>}</clipPath></defs>
    <g transform={`translate(${frame.dx || 0} ${frame.dy || 0})`}>
      <g clipPath={`url(#${id})`}>
        <image href={src} x={-frame.x} y={-frame.y} width="1536" height="1024"/>
      </g>
    </g>
  </svg>;
}
export function Bird({ className='', birdId='blue', pose='perched' }) {
  const clipId = useId();
  const bird = getBird(birdId) || getBird('blue');
  if (bird.id === 'blue') return <span className={`bird-artwork ${className}`} data-bird-id="blue"><Artwork className="churp-bird" frame={defaultBirdSkin.frames[pose] || defaultBirdSkin.frames.perched} src={defaultBirdSkin.src} pose={pose}/></span>;
  const frame = birdFrame(bird,pose);
  return <span className={`bird-artwork ${className}`} data-bird-id={bird.id}><svg className="churp-bird" viewBox="0 0 512 512" fill="none" aria-hidden="true" data-bird-pose={pose}>
    <svg x="36" y="0" width="440" height="440" viewBox={`${frame.x} ${frame.y} ${frame.width} ${frame.height}`} preserveAspectRatio="xMidYMax meet" overflow="hidden">
      <defs>
        <clipPath id={clipId}><rect x={frame.x} y={frame.y} width={frame.width} height={frame.height}/></clipPath>
        {frame.clip && <clipPath id={`${clipId}-outline`}><path d={frame.clip}/></clipPath>}
      </defs>
      <g clipPath={`url(#${clipId})`}><image href={frame.src} width="1254" height="1254" clipPath={frame.clip ? `url(#${clipId}-outline)` : undefined}/></g>
    </svg>
  </svg></span>;
}
export function LandingNest() {
  const frame={x:1024,y:512,clip:'M98 330Q120 303 156 325L191 355H370L419 307Q457 313 460 346L477 363Q485 443 431 478Q284 532 158 486Q103 465 98 390Z'};
  return <Artwork className="landing-nest-art" src={defaultBirdSkin.src} frame={frame}/>;
}

export default function BirdJourney({ journey, onDone }) {
  const ref=useRef();
  const [pose,setPose]=useState('takeoff');
  useEffect(() => {
    const node=ref.current, destination=document.querySelector('[data-bird-landing]');
    const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!node || !destination || !node.animate || motion.matches) {onDone();return;}
    const start=journey.start;
    // The chat is sliding right when mounted. Land at its final coordinates.
    const chatTransform=new DOMMatrix(getComputedStyle(destination.closest('.chat-layout')).transform);
    // Measure the artwork, not the button: its minimum touch size can be larger
    // than the scene. Match the resident exactly for a seamless landing.
    const resident=(destination.querySelector('.resident-bird') || destination).getBoundingClientRect();
    const residentSize=resident.width;
    const size=start.width;
    const end={x:resident.left-chatTransform.m41-(size-resident.width)/2,y:resident.top-chatTransform.m42-(start.height-resident.height)/2};
    const panelLeft=document.querySelector('.main-content').getBoundingClientRect().left;
    node.parentElement.style.clipPath=`inset(0 0 0 ${panelLeft}px)`;
    const startX=Math.min(start.x,innerWidth-size), startY=Math.max(0,start.y);
    const flightY=Math.max(64,Math.min(startY,end.y)-34);
    const landingScale=residentSize/size;
    const animation=node.animate([
      {offset:0,transform:`translate(${startX}px,${startY}px) rotate(-6deg) scale(1)`,opacity:1},
      {offset:.27,transform:`translate(${innerWidth+size}px,${flightY}px) rotate(-12deg) scale(1)`,opacity:1},
      {offset:.28,transform:`translate(${innerWidth+size}px,${flightY}px) scale(1)`,opacity:0},
      {offset:.30,transform:`translate(${panelLeft-size}px,${flightY}px) scale(1)`,opacity:0},
      {offset:.32,transform:`translate(${panelLeft-size*.9}px,${flightY}px) rotate(-4deg) scale(1)`,opacity:1},
      {offset:.8,transform:`translate(${end.x-36}px,${end.y-22}px) rotate(4deg) scale(.85)`,opacity:1},
      {offset:1,transform:`translate(${end.x}px,${end.y}px) rotate(0deg) scale(${landingScale})`,opacity:1},
    ],{duration:NEST_MOTION.flight,easing:'ease-in-out',fill:'forwards'});
    // Change only the pose; navigation and the smooth flight path remain independent.
    const sequence=[[.10,'up'],[.20,'down'],[.30,'up'],[.40,'down'],[.50,'up'],[.60,'down'],[.70,'glide'],[.82,'landing'],[.96,'perched']];
    const timers=sequence.map(([at,frame])=>setTimeout(()=>setPose(frame),NEST_MOTION.flight*at));
    animation.onfinish=onDone;
    const stop=()=>onDone();
    window.addEventListener('resize',stop,{once:true});
    motion.addEventListener('change',stop,{once:true});
    return () => {animation.cancel();timers.forEach(clearTimeout);window.removeEventListener('resize',stop);motion.removeEventListener('change',stop);};
  },[journey,onDone]);
  return <div className="bird-flight" aria-hidden="true"><div className="travelling-bird" ref={ref} style={{width:journey.start.width,height:journey.start.height}}><Bird birdId={journey.birdId} pose={pose}/></div></div>;
}

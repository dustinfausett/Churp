import React, {useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {X} from 'lucide-react';
import './chat-image.css';

export default function ChatImage({src, name, className}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={`chat-image-trigger ${className}`} data-image-preview
      aria-label={`Open image: ${name}`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <img src={src} alt={name} loading="lazy" />
    </button>
    {open && createPortal(<FullScreenImage src={src} name={name} onClose={() => setOpen(false)}/>, document.body)}
  </>;
}

function FullScreenImage({src, name, onClose}) {
  const dialog = useRef(null);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    const view = dialog.current;
    view.showModal();
    return () => {
      if (view.open) view.close();
    };
  }, []);

  return <dialog className="chat-image-viewer" aria-label={name} onClose={onClose} ref={dialog}
    onClick={event => { if (event.target === event.currentTarget) dialog.current.close(); }}>
    <button type="button" className="icon-button chat-image-close" aria-label="Close dialog" autoFocus
      onClick={() => dialog.current.close()}><X size={24}/></button>
    {failed ? <p role="alert">This image could not be displayed.</p> :
      <img src={src} alt={name} onError={() => setFailed(true)}/>}
  </dialog>;
}

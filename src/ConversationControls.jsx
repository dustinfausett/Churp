import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';

function ChatDisclosure({ label, buttonClass, panelClass, panelLabel, disabled, icon, children }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null), button = useRef(null), id = useId();

  useEffect(() => {
    if (!open) return;
    const outside = event => {
      if (!root.current?.contains(event.target)) setOpen(false);
    };
    const escape = event => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      if (root.current?.contains(document.activeElement)) button.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return <div className="chat-disclosure" ref={root}>
    <button ref={button} type="button" className={buttonClass} aria-label={label}
      aria-expanded={open} aria-controls={id} disabled={disabled} onClick={() => setOpen(value => !value)}>
      {icon}
    </button>
    <div id={id} className={panelClass} role="group" aria-label={panelLabel} hidden={!open}>
      {children(() => {
        if (root.current?.contains(document.activeElement)) button.current?.focus();
        setOpen(false);
      })}
    </div>
  </div>;
}

export function ConversationHeader({ name, backLabel, onBack, sharedItems, children }) {
  return <header className="compact-chat-header">
    <button type="button" className="icon-button compact-chat-back" aria-label={backLabel} onClick={onBack}>
      <ArrowLeft size={21}/>
    </button>
    <div className="compact-chat-title" tabIndex={-1}>
      <ChatDisclosure buttonClass="compact-chat-name" panelClass="compact-header-tools"
        panelLabel="Conversation controls" icon={<span>{name}</span>}>{children}</ChatDisclosure>
    </div>
    {sharedItems}
  </header>;
}

export function ComposerTools({ label, disabled, children }) {
  return <ChatDisclosure label={label} buttonClass="icon-button compact-composer-add" disabled={disabled}
    panelClass="compact-composer-menu" panelLabel={`${label} options`} icon={<Plus size={21}/>}>
    {children}
  </ChatDisclosure>;
}

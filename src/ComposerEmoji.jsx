import React, {useEffect, useRef, useState} from 'react';
import {EmojiArtwork} from './EmojiArtwork';
import {Smile} from 'lucide-react';

const emojis = ['😊','❤️','🙌','👍','🎉','😂','🌿','✨','👋','☀️','💬','🤍'];

export default function ComposerEmoji({textarea, value, onChange, disabled}) {
  const [open, setOpen] = useState(false);
  const picker = useRef(null);
  useEffect(() => {
    if (!open) return;
    const closeOutside = event => {
      if (!picker.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);
  function keepFocus(event) {
    if (document.activeElement === textarea.current) event.preventDefault();
  }
  function insert(emoji) {
    const input = textarea.current;
    const {selectionStart:start, selectionEnd:end} = input;
    if (value.length - (end - start) + emoji.length > input.maxLength) return;
    onChange(value.slice(0, start) + emoji + value.slice(end));
    setOpen(false);
    requestAnimationFrame(() => {
      if (input === textarea.current) input.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  }
  return <span className="composer-emoji" ref={picker}>
    <button className="icon-button" type="button" aria-label="Add emoji" aria-expanded={open}
      disabled={disabled} onMouseDown={keepFocus} onClick={() => { textarea.current?.focus({preventScroll:true}); setOpen(current => !current); }}><Smile size={19}/></button>
    {open && !disabled && <span className="emoji-picker" role="group" aria-label="Emoji picker">
      {emojis.map(emoji => <button type="button" key={emoji} aria-label={emoji} onMouseDown={keepFocus} onClick={() => insert(emoji)}><EmojiArtwork emoji={emoji} decorative/></button>)}
    </span>}
  </span>;
}

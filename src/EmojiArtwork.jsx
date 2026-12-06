import React from 'react';
import {REACTION_EMOJIS} from '../shared/reactions';

const supported = new Set([...REACTION_EMOJIS.map(({emoji}) => emoji), '💬']
  .map(emoji => emoji.replaceAll('\uFE0F', '')));
const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'});

export function EmojiArtwork({emoji, decorative = false}) {
  const normalized = emoji.replaceAll('\uFE0F', '');
  if (!supported.has(normalized)) return emoji;
  const code = [...normalized].map(char => char.codePointAt(0).toString(16)).join('-');
  return <><img className="emoji-artwork" src={`/emoji/${code}.png`} alt="" draggable={false}/><span className="visually-hidden" aria-hidden={decorative || undefined}>{emoji}</span></>;
}

export function emojiText(text) {
  if (!/\p{Extended_Pictographic}/u.test(text)) return text;
  return Array.from(graphemes.segment(text), ({segment,index}) => (
    <React.Fragment key={index}>{supported.has(segment.replaceAll('\uFE0F', '')) ? <EmojiArtwork emoji={segment}/> : segment}</React.Fragment>
  ));
}

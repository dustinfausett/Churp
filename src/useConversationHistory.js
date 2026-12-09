import {useLayoutEffect, useRef} from 'react';

const scrollTolerance = 2;
const inputWindow = 1200;
const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export default function useConversationHistory(conversationId, latestId, ownLatest, follow = true) {
  const viewport = useRef(null);
  const history = useRef(null);
  const pinned = useRef(true);
  const lastScrollInput = useRef(-Infinity);
  const prepend = useRef(null);
  const previousLatest = useRef(null);

  function latestTop() {
    const box = viewport.current;
    const content = history.current;
    if (!box || !content) return 0;
    const bottom = Math.max(0, box.scrollHeight - box.clientHeight);
    if (!content.nextElementSibling) return bottom;
    const bounds = box.getBoundingClientRect();
    const contentBottom = content.getBoundingClientRect().bottom;
    const gap = parseFloat(getComputedStyle(box).paddingBottom) || 0;
    return Math.max(0, Math.min(bottom, box.scrollTop + contentBottom - bounds.bottom + gap));
  }

  function alignLatest() {
    const box = viewport.current;
    const top = latestTop();
    if (box && Math.abs(box.scrollTop - top) > scrollTolerance) box.scrollTo({top, behavior: 'instant'});
  }

  function jumpToLatest() {
    pinned.current = true;
    lastScrollInput.current = -Infinity;
    alignLatest();
  }

  function markScrollInput() {
    lastScrollInput.current = performance.now();
  }

  function onScroll() {
    const box = viewport.current;
    if (!follow || !box) return;
    const atLatest = Math.abs(box.scrollTop - latestTop()) <= scrollTolerance;
    if (performance.now() - lastScrollInput.current < inputWindow || !pinned.current) {
      pinned.current = atLatest;
    } else if (!atLatest) {
      alignLatest();
    }
  }

  const scrollHandlers = {
    onScroll,
    onWheel: markScrollInput,
    onTouchMove: markScrollInput,
    onKeyDown: event => {
      if (event.target === event.currentTarget && scrollKeys.has(event.key)) markScrollInput();
    },
    onPointerDown: event => {
      if (event.pointerType === 'mouse' && event.target === event.currentTarget) markScrollInput();
    }
  };

  function preservePositionOnPrepend() {
    const box = viewport.current;
    if (!box) return;
    pinned.current = false;
    prepend.current = {top: box.scrollTop, height: history.current?.offsetHeight || 0};
  }

  useLayoutEffect(() => {
    pinned.current = true;
    lastScrollInput.current = -Infinity;
    prepend.current = null;
    previousLatest.current = null;
  }, [conversationId]);

  useLayoutEffect(() => {
    const box = viewport.current;
    const content = history.current;
    if (!box || !content) return;
    if (prepend.current) {
      const {top, height} = prepend.current;
      prepend.current = null;
      box.scrollTop = top + content.offsetHeight - height;
      return;
    }
    const firstMessageLoad = latestId != null && previousLatest.current == null;
    const changed = latestId != null && latestId !== previousLatest.current;
    previousLatest.current = latestId;
    if (follow && (firstMessageLoad || (changed && ownLatest))) jumpToLatest();
    else if (follow && pinned.current) alignLatest();
  });

  useLayoutEffect(() => {
    const box = viewport.current;
    const content = history.current;
    if (!follow || !box || !content) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) alignLatest();
    });
    observer.observe(box);
    observer.observe(content);
    const frame = requestAnimationFrame(() => {
      if (pinned.current) alignLatest();
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [conversationId, follow]);

  return {viewport, history, scrollHandlers, jumpToLatest, preservePositionOnPrepend};
}

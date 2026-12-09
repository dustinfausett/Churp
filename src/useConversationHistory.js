import {useLayoutEffect, useRef} from 'react';

const followDistance = 48;

export default function useConversationHistory(conversationId, latestId, ownLatest, follow = true) {
  const viewport = useRef(null);
  const history = useRef(null);
  const pinned = useRef(true);
  const prepend = useRef(null);
  const previousLatest = useRef(null);

  function latestTop() {
    const box = viewport.current;
    const content = history.current;
    if (!box || !content) return 0;
    const bounds = box.getBoundingClientRect();
    const contentBottom = content.getBoundingClientRect().bottom;
    const gap = parseFloat(getComputedStyle(box).paddingBottom) || 0;
    return Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop + contentBottom - bounds.bottom + gap));
  }

  function jumpToLatest() {
    pinned.current = true;
    const box = viewport.current;
    const top = latestTop();
    if (box && Math.abs(box.scrollTop - top) > 1) box.scrollTo({top, behavior: 'instant'});
  }

  function onScroll() {
    const box = viewport.current;
    if (follow && box) pinned.current = Math.abs(box.scrollTop - latestTop()) <= followDistance;
  }

  function preservePositionOnPrepend() {
    const box = viewport.current;
    if (!box) return;
    pinned.current = false;
    prepend.current = {top: box.scrollTop, height: history.current?.offsetHeight || 0};
  }

  useLayoutEffect(() => {
    pinned.current = true;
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
    const changed = latestId != null && latestId !== previousLatest.current;
    previousLatest.current = latestId;
    if (follow && (pinned.current || (changed && ownLatest))) jumpToLatest();
  });

  useLayoutEffect(() => {
    const box = viewport.current;
    const content = history.current;
    if (!follow || !box || !content) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) jumpToLatest();
    });
    observer.observe(box);
    observer.observe(content);
    return () => observer.disconnect();
  }, [conversationId, follow]);

  return {viewport, history, onScroll, jumpToLatest, preservePositionOnPrepend};
}

import { ReadThrough, sightingArgs } from '../../web/read-through.mjs';
import { revisionOf } from '../../web/message-edit-writing.mjs';

// Neighbours in a thread may have intervening sequences from another
// thread or topic. Never treat an unobserved sequence as read.
export function visibleRuns(items) {
  const runs = [];
  for (const item of items.sort((a, b) => a.seq - b.seq)) {
    const { id, seq } = item;
    let run = runs.at(-1);
    if (!run || run.through + 1 !== seq) {
      run = { from: seq, versions: new Map() };
      runs.push(run);
    }
    run.through = seq;
    run.versions.set(seq, { id, revision: revisionOf(item) });
  }
  return runs;
}

// Core can omit a message if the author edited it between paint and commit.
export function confirms(request, answer) {
  const { result } = answer ?? {};
  const { from_seq, seq, seen_revisions } = request.args;
  return answer?.recorded === true && answer.status === 'committed' && !answer.error &&
    answer.instance_id === request.instance_id && answer.operation_id === request.operation_id &&
    answer.kind === request.kind && result?.topic_id === request.target.topic_id &&
    result.from_seq === from_seq && result.seq === seq && Number.isSafeInteger(result.acknowledged) &&
    result.acknowledged >= 0 && !!result.seen_revisions && typeof result.seen_revisions === 'object' &&
    !Array.isArray(result.seen_revisions) && Object.entries(result.seen_revisions).every(
      ([id, rev]) => Object.hasOwn(seen_revisions, id) && seen_revisions[id] === rev);
}

export function exposed(box, top, bottom) {
  const height = Math.min(box.bottom, bottom) - Math.max(box.top, top);
  const middle = (top + bottom) / 2;
  return height > 0 && (height >= box.height / 2 || box.top <= middle && box.bottom >= middle);
}

function visible(card, words, doc, win) {
  if (!words.isConnected || words.closest('[hidden],[inert],[aria-hidden="true"],[data-fold-lines]') ||
      words.querySelector('.message-more')) return false;
  const viewport = win.visualViewport;
  const top = viewport?.offsetTop ?? 0, left = viewport?.offsetLeft ?? 0;
  const bottom = top + (viewport?.height ?? win.innerHeight);
  if (!exposed(card.getBoundingClientRect(), top, bottom)) return false;
  const box = words.getBoundingClientRect();
  const x = Math.max(left, box.left), y = Math.max(top, box.top);
  const right = Math.min(left + (viewport?.width ?? win.innerWidth), box.right);
  const end = Math.min(bottom, box.bottom);
  // A card behind a panel or entirely clipped inside a scroller is not shown.
  return x < right && y < end && words.contains(doc.elementFromPoint((x + right) / 2, (y + end) / 2));
}

// One observer per visit, bound to the actual keyed card and painted revision.
// The observer narrows scroll work to on-screen candidates. Always measure
// again before reporting, including after a queued write or a busy retry.
export function observeReading(host, signal, { api, bootstrap }, cards, onRead) {
  const doc = host.ownerDocument, win = doc.defaultView;
  const { actor, instance_id } = bootstrap;
  const { authority_id, authority_epoch } = bootstrap.authority;
  const current = () => !signal.aborted && !api.signedOut && !api.peopleChecking &&
    bootstrap.actor === actor && bootstrap.instance_id === instance_id &&
    bootstrap.authority.authority_id === authority_id && bootstrap.authority.authority_epoch === authority_epoch;
  const active = () => current() && doc.visibilityState === 'visible' && doc.hasFocus() && !doc.querySelector('dialog[open]');
  const candidates = new Set(), observed = new Set(), confirmed = new WeakMap();
  let frame, paint, topic, thread, observer, folds, refresh, recheck;
  function shown(id) {
    const entry = cards.get(id), item = entry?.item;
    if (!item || item.author_id === actor || item.withheld || item.removal || item.topic_id !== topic ||
        entry.card.parentNode !== host || host.dataset.threadId !== thread ||
        !visible(entry.card, entry.words, doc, win)) return;
    return item;
  }
  const reports = new ReadThrough({ async send(topicId, from, through, versions) {
    const automaticRead = () => {
      if (!active() || topic !== topicId) return false;
      const valid = [...versions].every(([seq, { id, revision }]) => {
        const item = shown(id);
        return item?.seq === seq && revisionOf(item) === revision;
      });
      // Overlapping sightings can merge while an earlier receipt is pending.
      // Let ReadThrough drop the stale range before measuring its survivors.
      if (!valid) requestScan(versions);
      return valid;
    };
    if (!automaticRead()) return;
    const request = { v: 1, instance_id, operation_id: win.crypto.randomUUID(), kind: 'topic.read_through',
      target: { topic_id: topicId }, expected: { authority: { authority_id, authority_epoch } },
      args: sightingArgs(from, through, versions) };
    const answer = await api.command(request, { signal, automaticRead });
    if (!current() || !confirms(request, answer)) return;
    // A newly unfolded message can adjoin an already confirmed run.
    // Keep the next range limited to previously unseen revisions.
    for (const [id, revision] of Object.entries(answer.result.seen_revisions)) {
      const entry = cards.get(id);
      if (entry) confirmed.set(entry.card, revision);
    }
    // Refresh on the next frame without waiting for a slower, unrelated run.
    if (answer.result.acknowledged && !refresh) refresh = win.requestAnimationFrame(() => {
      refresh = null;
      if (current()) onRead();
    });
    return answer;
  } });
  function report() {
    frame = null;
    if (!active() || paint) return;
    const items = [];
    for (const card of candidates) {
      if (recheck && !recheck.has(card.dataset.id)) continue;
      const entry = cards.get(card.dataset.id);
      if (entry?.card !== card || confirmed.get(card) === revisionOf(entry.item)) continue;
      const item = shown(card.dataset.id);
      if (item) items.push(item);
    }
    for (const { from, through, versions } of visibleRuns(items)) {
      void reports.seen(topic, from, through, [], versions);
    }
  }
  function requestScan(versions) {
    if (signal.aborted) return;
    // A scroll or paint checks all candidates. A stale range alone must
    // never retry a refused read elsewhere on the page.
    if (!frame) {
      recheck = versions && new Set();
      frame = win.requestAnimationFrame(report);
    }
    if (!versions) recheck = null;
    else if (recheck) for (const { id } of versions.values()) recheck.add(id);
  }
  function schedule() { requestScan(); }
  function bind() {
    paint = null;
    if (signal.aborted) return;
    if (!observer) {
      observer = new win.IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting && observed.has(target)) candidates.add(target);
          else candidates.delete(target);
        }
        schedule();
      }, { threshold: [0, 0.5] });
      folds = new win.MutationObserver(schedule);
      folds.observe(host, { subtree: true, attributes: true, attributeFilter: ['hidden', 'data-fold-lines', 'inert'] });
      for (const node of [win, win.visualViewport].filter(Boolean)) {
        node.addEventListener('resize', schedule, { signal });
        node.addEventListener('scroll', schedule, { signal, capture: true, passive: true });
      }
      win.addEventListener('focus', schedule, { signal });
      doc.addEventListener('visibilitychange', schedule, { signal });
      doc.addEventListener('close', schedule, { signal, capture: true });
    }
    for (const card of observed) if (!cards.has(card.dataset.id) || card.parentNode !== host) {
      observer.unobserve(card);
      observed.delete(card);
      candidates.delete(card);
    }
    for (const { card } of cards.values()) if (!observed.has(card)) {
      observed.add(card);
      observer.observe(card);
    }
    schedule();
  }
  signal.addEventListener('abort', () => {
    observer?.disconnect();
    folds?.disconnect();
    win.cancelAnimationFrame(frame);
    win.cancelAnimationFrame(paint);
    win.cancelAnimationFrame(refresh);
  }, { once: true });
  function painted(topicId, threadId) {
    topic = topicId;
    thread = threadId;
    if (!paint) paint = win.requestAnimationFrame(bind);
  }
  return { painted, schedule };
}

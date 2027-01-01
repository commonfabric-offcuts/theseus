import { afterPaint } from '../../web/after-paint.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { messageWriter } from '../../web/message-attribution.mjs';
import { mountAsk } from './ask.mjs';
import { askFor } from './feed-ask.mjs';
import { observeReading } from './reading.mjs';
import { homeRows, homeSource } from './topic-home-rows.mjs';

const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const batchSize = 4;

// The global For you control floats above the phone's scrolling column.
// Give it room only while it would cover the topic's composer.
export function keepComposerReachable(topic, composer, signal) {
  const doc = topic.ownerDocument, win = doc.defaultView;
  const forYou = doc.getElementById('for-you'), phone = win.matchMedia('(max-width: 760px)');
  let frame;
  const schedule = () => {
    if (frame != null || signal.aborted) return;
    frame = win.requestAnimationFrame(() => {
      frame = null;
      let clearance = 0;
      if (phone.matches && !topic.hidden && topic.hasAttribute('data-topic-home') && !composer.hidden) {
        const area = composer.getBoundingClientRect(), floating = forYou.getBoundingClientRect();
        if (floating.height && area.top < floating.bottom && area.bottom > floating.top)
          clearance = Math.ceil(Math.max(0, topic.getBoundingClientRect().right - floating.left + 8));
      }
      const inset = clearance + 'px';
      if (composer.style.getPropertyValue('--composer-clearance') !== inset)
        composer.style.setProperty('--composer-clearance', inset);
    });
  };
  const resize = new win.ResizeObserver(schedule);
  resize.observe(forYou);
  resize.observe(topic);
  win.addEventListener('scroll', schedule, { signal, passive: true });
  win.addEventListener('resize', schedule, { signal });
  signal.addEventListener('abort', () => {
    resize.disconnect();
    win.cancelAnimationFrame(frame);
    composer.style.removeProperty('--composer-clearance');
  }, { once: true });
  return schedule;
}

export function mountTopicHome(host, signal, session) {
  const doc = host.ownerDocument, win = doc.defaultView;
  const { api, bootstrap } = session;
  const cards = new Map(), entries = new Map(), shownAnswers = new Map(), settledAsks = new Map();
  const ordered = [];
  const reading = observeReading(host, signal, session, cards, session.checkHands);
  let views, generation = 0, cancel, inFlight, writing, wake, openingReply, latest, closed = true;

  function retire(entry) {
    if (writing?.entry === entry) writing.close();
    entry.life?.abort();
    entry.preview?.retire();
    cards.delete(entry.message);
  }

  function reorder() {
    if (!ordered.length) {
      host.replaceChildren();
      return;
    }
    // A settled card's space stays in the visit while the reader moves on.
    const standing = ordered.map(entry => entry.panel);
    for (const panel of [...host.children].reverse()) {
      if (panel.classList.contains('topic-home-space')) {
        const before = standing.indexOf(panel.nextElementSibling);
        standing.splice(before < 0 ? standing.length : before, 0, panel);
      }
    }
    let before = host.firstElementChild;
    for (const panel of standing) {
      if (panel !== before) host.insertBefore(panel, before);
      before = panel.nextElementSibling;
    }
  }

  function leaveSpace(entry) {
    const height = entry.panel.getBoundingClientRect().height;
    const spacer = doc.createElement('div');
    spacer.className = 'topic-home-space';
    spacer.setAttribute('aria-hidden', 'true');
    spacer.style.height = height + 'px';
    entry.panel.replaceWith(spacer);
  }

  function removeConfirmed(entry) {
    const position = ordered.indexOf(entry);
    if (position < 0) return;
    const next = ordered[position + 1] || ordered[position - 1];
    const ownsFocus = entry.panel.contains(doc.activeElement);
    leaveSpace(entry);
    ordered.splice(position, 1);
    retire(entry);
    entries.delete(entry.row.id);
    if (!ordered.length) host.replaceChildren();
    if (ownsFocus) (next?.title || doc.getElementById('topic-new')).focus({ preventScroll: true });
    session.checkHands();
  }

  async function openReply(entry, ask, done) {
    if (openingReply) throw Error('A reply is already opening.');
    openingReply = writeReply(entry, ask, done);
    try {
      await openingReply;
    } finally {
      openingReply = null;
    }
  }

  async function writeReply(entry, ask, done) {
    if (writing && !await writing.keep()) throw Error('Could not keep the active reply.');
    writing?.close();
    const source = async () => {
      entry.life.signal.throwIfAborted();
      const value = checkedView(await api.view('source', {
        source_ref: { kind: 'message', id: ask.id },
      }, { signal: entry.life.signal }), bootstrap.instance_id);
      if (value.source_ref?.id !== ask.id || value.topic_id !== views.topic.id || value.revision !== ask.revision ||
          value.dossier?.root_id !== entry.row.id || !askFor({ ...value, id: ask.id }, bootstrap.actor)?.canWrite ||
          session.away?.(value.topic_id, entry.row.id)) throw Error('This Ask is no longer available.');
      return value;
    };
    const item = await source();
    entry.life.signal.throwIfAborted();
    const editor = doc.createElement('div');
    editor.className = 'topic-home-editor';
    const owner = new AbortController();
    const editorSignal = AbortSignal.any([entry.life.signal, owner.signal]);
    const close = () => {
      owner.abort();
      entry.body.inert = false;
      editor.remove();
      if (writing?.close === close) writing = null;
    };
    entry.panel.append(editor);
    try {
      const keep = await session.writeHomeReply(editor, item, editorSignal, done, async () => {
        if (await writing?.keep()) {
          close();
          entry.title.focus({ preventScroll: true });
        }
      }, source);
      editorSignal.throwIfAborted();
      entry.body.inert = true;
      writing = { entry, keep, close };
    } catch (error) {
      close();
      throw error;
    }
  }

  function present(entry, item) {
    if (!homeSource(item, entry.row, views.topic.id, bootstrap.actor)) {
      if (entry.row.kind === 'answer') shownAnswers.delete(entry.row.id);
      dropEntry(entry);
      return;
    }
    const stamp = JSON.stringify([item.revision, item.preview, item.question, item.reactions?.answer_revision,
      item.attachments, item.unavailable_file_ids]);
    if (entry.stamp === stamp) return;
    // An editor with a newer source keeps its draft and checks before Send.
    if (writing?.entry === entry && entry.row.kind === 'ask') return;
    retire(entry);
    entry.preview = null;
    entry.life = new AbortController();
    entry.stamp = stamp;
    if (entry.row.kind === 'ask') {
      const ask = askFor(item, bootstrap.actor, entry.nameOf(messageWriter(item)));
      mountAsk(entry.body, {
        ask, api, instanceId: bootstrap.instance_id, authority: () => bootstrap.authority,
        signal: AbortSignal.any([signal, entry.life.signal]),
        openReply: (_, done) => openReply(entry, ask, done),
        refreshAsk: session.checkHands,
        showReceipt() {
          removeConfirmed(entry);
        },
        settled(result) {
          settledAsks.set(ask.id, result.until_ms ?? Infinity);
          scheduleSnoozes();
        },
      });
      return;
    }
    entry.preview = session.drawHomeAnswer(entry.body, item, entry.nameOf, reading.schedule);
    cards.set(item.id, { item, card: entry.panel, words: entry.preview.words });
    shownAnswers.set(entry.row.id, entry.row.hand);
    reading.painted(views.topic.id);
  }

  function dropEntry(entry, repaint) {
    const drop = () => {
      retire(entry);
      leaveSpace(entry);
      entries.delete(entry.row.id);
      const index = ordered.indexOf(entry);
      if (index >= 0) ordered.splice(index, 1);
      if (!ordered.length) host.replaceChildren();
      repaint?.();
    };
    if (writing?.entry !== entry) {
      drop();
      return;
    }
    if (entry.retiring) return;
    entry.body.hidden = true;
    entry.retiring = true;
    const writer = writing;
    void writer.keep().then(saved => {
      entry.retiring = false;
      if (saved && !signal.aborted && writing === writer) drop();
    });
  }

  function scheduleSnoozes() {
    win.clearTimeout(wake);
    let next = Infinity;
    for (const [id, until] of settledAsks) {
      if (until <= Date.now()) settledAsks.delete(id);
      else next = Math.min(next, until);
    }
    if (Number.isFinite(next)) wake = win.setTimeout(() => {
      scheduleSnoozes();
      session.checkHands();
    }, Math.min(2147483647, next - Date.now()));
  }

  function queue() {
    if (cancel || inFlight || closed || doc.hidden || signal.aborted) return;
    const pending = ordered.filter(entry => entry.checked !== generation && !entry.failed).slice(0, batchSize);
    if (!pending.length) return;
    const stamp = generation, topic = views.topic.id;
    cancel = afterPaint(win, () => {
      cancel = null;
      if (closed || doc.hidden || stamp !== generation || signal.aborted) return queue();
      const ids = pending.map(entry => entry.message);
      inFlight = load(topic, ids, stamp, pending).finally(() => {
        inFlight = null;
        queue();
      });
    });
  }

  async function load(topic, ids, stamp, pending) {
    const current = () => !closed && !signal.aborted && stamp === generation;
    try {
      const answer = checkedView(await api.view('topic_messages', { topic_id: topic, message_ids: ids },
        { signal, readClass: 'background' }), bootstrap.instance_id);
      if (!current()) return;
      if (!Array.isArray(answer.items) || answer.items.length > ids.length ||
          answer.items.some(item => !ids.includes(item.id) || item.topic_id !== topic))
        throw Error('Unexpected topic home sources.');
      const sources = new Map(answer.items.map(item => [item.id, item]));
      for (const entry of pending) {
        if (entries.get(entry.row.id) !== entry) continue;
        entry.checked = stamp;
        present(entry, sources.get(entry.message));
      }
    } catch (error) {
      if (!current()) return;
      const code = error.details?.error?.code ?? error.code;
      const unreadable = code === 'FORBIDDEN' && error.details?.error?.message === 'No readable source';
      if (ids.length > 1 && (code === 'VIEW_TOO_LARGE' || code === 'NOT_FOUND' || error.status === 404 || unreadable)) {
        const half = Math.ceil(ids.length / 2);
        await load(topic, ids.slice(0, half), stamp, pending.slice(0, half));
        if (current()) await load(topic, ids.slice(half), stamp, pending.slice(half));
        return;
      }
      for (const entry of pending) {
        if (entries.get(entry.row.id) !== entry) continue;
        entry.checked = stamp;
        if (writing?.entry === entry) continue;
        retire(entry);
        entry.stamp = null;
        entry.failed = true;
        const retry = doc.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Couldn’t load this message. Retry';
        retry.onclick = () => {
          entry.failed = false;
          entry.checked = null;
          retry.disabled = true;
          queue();
        };
        entry.body.replaceChildren(retry);
      }
    }
  }

  signal.addEventListener('abort', () => {
    cancel?.();
    win.clearTimeout(wake);
    writing?.close();
    for (const entry of entries.values()) retire(entry);
    host.replaceChildren();
  }, { once: true });
  doc.addEventListener('visibilitychange', queue, { signal });

  return {
    async keep(close = false) {
      if (openingReply) await openingReply.catch(() => {});
      const active = writing;
      if (!active) return true;
      if (!await active.keep()) return false;
      if (close && writing === active) active.close();
      return true;
    },
    paint(next, rows, nameOf) {
      latest = [next, rows, nameOf];
      closed = !rows;
      if (next !== views || closed) {
        views = next;
        generation++;
        for (const entry of entries.values()) entry.failed = false;
      }
      const candidates = rows ? homeRows(rows, shownAnswers, settledAsks) : [];
      const keep = new Map(candidates.map(row => [row.id, row]));
      const prior = ordered.map(entry => entry.row.id);
      for (const [id, entry] of entries) {
        const row = keep.get(id);
        if (row?.hand.message === entry.message && row.kind === entry.row.kind) continue;
        if (writing?.entry === entry && row) keep.delete(id);
        dropEntry(entry, writing?.entry === entry ? () => this.paint(...latest) : undefined);
      }
      const byVisit = new Set([...prior, ...keep.keys()]);
      ordered.length = 0;
      for (const id of byVisit) {
        const row = keep.get(id);
        if (!row) continue;
        let entry = entries.get(row.id);
        if (!entry) {
          const panel = doc.createElement('article'), heading = doc.createElement('header');
          panel.className = 'topic-home-entry';
          panel.dataset.id = row.hand.message;
          const title = doc.createElement('a'), date = doc.createElement('time');
          const body = doc.createElement('div');
          heading.append(title, date);
          panel.append(heading, body);
          title.href = '/clew/?' + new URLSearchParams({ topic: next.topic.id, message: row.id });
          title.dataset.threadId = row.id;
          date.dateTime = new Date(row.hand.since).toISOString();
          date.textContent = time.format(row.hand.since);
          entry = { panel, title, body, row, message: row.hand.message, nameOf };
          entries.set(row.id, entry);
        }
        entry.row = row;
        entry.nameOf = nameOf;
        if (entry.title.textContent !== row.title) entry.title.textContent = row.title;
        ordered.push(entry);
      }
      if (closed) host.replaceChildren();
      else reorder();
      queue();
      return keep;
    },
  };
}

import { handOffLinks } from './full-app-links.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { inlineWords } from '../../web/message-format.mjs';
import { pinUpdateButton } from '../../web/cover-refresh.mjs';
import { pinContent, pinTarget } from './pin-content.mjs';
import { pinAttempt, pinKey, pinHeading, syncPins } from './pins-load.mjs';
import { markTableCells } from './tables.mjs';

// Counts, waits and unread badges aren't part of a Clew pin's body.
// Core supplies an edit time for messages and a revision for Notebook
// pages. A file removal doesn't change its message's edit time.
function contentKey(pin) {
  return JSON.stringify([pin.root_id, pin.revision, pin.edited_ms, pin.sent_ms, pin.title,
    pin.link_seq, pin.url, pin.gone, pin.moved, pin.destination, pin.agent_writer,
    pin.attachment, pin.latest_attachment, pin.update_message?.id, pin.update_message?.revision]);
}
const wikiHits = new Set(['pin_workspace', 'knowledge_page', 'linked_knowledge']);
function recheck(kind, hits) {
  if (kind === 'wiki_page') return hits.has('reload') || [...hits].some(hit => wikiHits.has(hit));
  if (kind === 'cover') return hits.has('reload') || hits.has('acts');
  if (kind === 'dossier') return [...hits].some(hit => !wikiHits.has(hit) && hit !== 'memory' && hit !== 'reopen');
  return false;
}

const attempts = new Map();
let style;

export function loadStyle(doc) {
  return style ??= new Promise((resolve, reject) => {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./pinned-pieces.css', import.meta.url);
    link.onload = resolve;
    link.onerror = () => { style = null; link.remove(); reject(Error('Pinned pieces styles unavailable.')); };
    doc.head.append(link);
  });
}

export function mountPins({ page, entry, tabs, signal, session, topicId, workspaceId, place, current,
  navigate, confirmed, mountPhoneNav, close, searchSignal }) {
  const doc = page.ownerDocument, { api, bootstrap } = session;
  const desktop = doc.defaultView.matchMedia('(min-width: 1200px) and (min-height: 640px)');
  const make = (tag, cls, words) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (words) node.textContent = words;
    return node;
  };
  const click = (label, action, cls) => {
    const button = make('button', cls, label);
    button.type = 'button';
    button.onclick = action;
    return button;
  };
  const live = () => current() && page.dataset.topic === topicId;
  const read = async (name, args, readSignal = signal, readClass) => checkedView(
    await api.view(name, args, { signal: readSignal, whileBusy: live, readClass }), bootstrap.instance_id);
  let pins = [], besidePin, besideCard, behind, choosing;
  const holder = doc.getElementById('topic-views'), feed = tabs.querySelector('.open-feed');
  const host = doc.getElementById('pins-gallery');
  const header = make('header', 'pins-heading'), toolbar = make('div', 'pins-bar');
  const path = make('div', 'pins-path'), title = make('h1'), summary = make('div', 'topic-summary');
  mountPhoneNav(header, close, signal, { searchSignal });
  header.append(path, title, summary);
  const status = make('p', 'pins-status');
  status.setAttribute('role', 'status');
  const grid = make('div', 'pins-grid'), addList = make('section', 'pins-picker');
  addList.hidden = true;
  addList.setAttribute('aria-label', 'Choose a piece to pin');
  const side = make('aside', 'pins-beside');
  side.hidden = true;
  side.setAttribute('aria-label', 'Pinned beside the chat');
  const sideBar = make('header', 'pins-bar');
  const showThreads = click('Show threads', () => clearSide(true));
  sideBar.append(make('strong', null, 'Pinned'), showThreads);
  const switches = make('nav', 'pins-switches');
  switches.setAttribute('aria-label', 'Other pinned pieces');
  const sideContent = make('div', 'pins-beside-content');
  side.append(sideBar, switches, sideContent);
  const add = click('Add', () => void showAdd());
  add.setAttribute('aria-expanded', 'false');
  toolbar.append(add);
  host.append(header, toolbar, status, addList, grid);
  page.append(side);

  function tell(words, host = status) { host.textContent = words; }
  function explain(error, host) {
    if (live()) tell(error.message || 'Pinned pieces could not be opened.', host);
  }

  function release(node) { node.dispatchEvent(new Event('pin-close')); }
  function reset(host) {
    for (const card of host.querySelectorAll('.pins-card')) release(card);
    host.replaceChildren();
  }

  function clearSide(focus) {
    if (side.hidden) return;
    besidePin = besideCard = null;
    reset(sideContent);
    place.paint(() => {
      side.hidden = true;
      delete page.dataset.pinsBeside;
    });
    if (focus) entry.focus({ preventScroll: true });
  }

  function showBeside(pin, nextFocus) {
    if (!desktop.matches || !live()) return;
    if (!host.hidden) return close(() => {
      const current = pins.find(piece => pinKey(piece) === pinKey(pin));
      if (current && !current.gone && !current.moved) showBeside(current, nextFocus);
    });
    besidePin = pinKey(pin);
    if (page.hasAttribute('data-cover-side')) page.querySelector('#cover-side button')?.click();
    reset(sideContent);
    place.paint(() => {
      side.hidden = false;
      page.dataset.pinsBeside = '';
    });
    updateSwitches();
    const item = besideCard = card(pin, 'side');
    sideContent.append(item.node);
    void item.open();
    if (nextFocus) item.node.querySelector('.pins-piece-name').focus({ preventScroll: true });
    else showThreads.focus({ preventScroll: true });
  }

  function updateSwitches() {
    syncPins(switches, pins.filter(pin => pinKey(pin) !== besidePin && !pin.gone && !pin.moved), (pin, row) => {
      const button = row ?? click('', null);
      const label = pin.title || 'Pinned piece';
      if (button.textContent !== label) button.textContent = label;
      button.onclick = event => showBeside(pin, event.currentTarget);
      return button;
    });
  }

  function sourceButton(pin) {
    if (pin.moved && pin.destination) return click('Its thread', () => navigate(pin.destination.id, pin.id));
    if (!pin.moved && pin.root_id) return click('Its thread', () => navigate(topicId, pin.root_id));
    return null;
  }

  // A fixed scrollTop still lets the reader's line jump when a table
  // above it grows. Measure around the synchronous swap, never across
  // the network wait. The next grid row also handles two-column layouts.
  function anchorBelow(node) {
    if (host.hidden || !host.scrollTop || node.parentNode !== grid) return;
    const edge = header.getBoundingClientRect().bottom;
    const box = node.getBoundingClientRect();
    if (box.top >= edge) return;
    const focused = doc.activeElement?.closest('.pins-card');
    for (let row = node.nextElementSibling; row; row = row.nextElementSibling) {
      const { top, bottom } = row.getBoundingClientRect();
      if (top >= host.getBoundingClientRect().bottom) return;
      if (top === box.top || bottom <= edge || box.bottom > edge && row !== focused) continue;
      return () => {
        const shift = row.getBoundingClientRect().top - top;
        if (shift) host.scrollTop += shift;
      };
    }
  }

  function card(pin, size) {
    const node = make('article', 'pins-card'), line = make('div', 'pins-item-bar');
    const details = make('div', 'pins-details'), controls = make('div', 'pins-actions');
    const title = click(pin.title || (pin.gone ? 'Link removed' : 'Pinned piece'), () => {
      if (details.hidden) void open();
      else close();
    }, 'pins-piece-name');
    node.dataset.pin = pinKey(pin);
    line.append(title);
    pinHeading(line, title, pin);
    node.append(line);
    details.hidden = true;
    title.setAttribute('aria-expanded', 'false');
    node.append(details, controls);
    let request, pending, updateTarget, dispose, frameWatcher, reveal, version, latest = pin, retry = false;
    let hasFiles = false, checkAfterRead = false;
    const cardStatus = make('p', 'pins-status');
    cardStatus.setAttribute('role', 'status');
    node.append(cardStatus);
    session.statusLine.pin(node, pin);
    function releaseBody() {
      request?.abort();
      request = updateTarget = null;
      frameWatcher?.disconnect();
      cancelAnimationFrame(reveal);
      delete details.dataset.loadingFrame;
      dispose?.();
      dispose = null;
    }
    function updateHeading() {
      pin = latest;
      pinHeading(line, title, pin);
    }
    function close() {
      pending?.abort();
      pending = null;
      releaseBody();
      details.replaceChildren();
      node.classList.remove('with-table');
      details.hidden = true;
      title.setAttribute('aria-expanded', 'false');
      // Collapsing cancels the body, but the new summary is confirmed.
      if (pin !== latest) updateHeading();
      controls.querySelector('.topic-pin-update')?.remove();
    }
    // A refresh is independent of the pinned body's revision. Keep the
    // ordinary control current without remounting a file or losing focus.
    function updateControl() {
      const old = controls.querySelector('.topic-pin-update');
      if (!updateTarget || latest.refresh?.state === 'pending' ||
          latest.update_message?.acts?.message_refresh?.state === 'pending') return old?.remove();
      const { refresh, refresh_revision } = latest;
      const cover = latest.kind === 'cover';
      const target = latest.kind === 'picture' ? latest.update_message :
        cover ? { ...updateTarget, refresh, refresh_revision } :
          { ...updateTarget, acts: { message_refresh: refresh, message_refresh_revision: refresh_revision } };
      const button = pinUpdateButton(doc, target, cover, old, () => live() && node.isConnected && !!request);
      if (!button) old?.remove();
      else if (!old) controls.prepend(button);
    }
    function patch(next, hits) {
      session.statusLine.pin(node, next);
      const changed = contentKey(latest) !== contentKey(next);
      latest = next;
      if (!changed && updateTarget) updateControl();
      // A carrier change names the topic, not the affected file. A reload
      // may skip that event. Compare only cached messages carrying files.
      const files = (next.kind === 'message' || next.kind === 'dossier') &&
        (hits.has('file_carriers') || hits.has('reload') || hits.has('reopen'));
      if (files && pending && !changed) checkAfterRead = true;
      if (!retry && !recheck(next.kind, hits) && !(files && hasFiles && !pending)) {
        if (!changed && pending) return;
        if (contentKey(pin) === contentKey(next)) {
          if (changed) {
            pending?.abort();
            pending = null;
          }
          return;
        }
      }
      if (details.hidden) {
        const restore = anchorBelow(node);
        updateHeading();
        restore?.();
      } else void open(next);
    }
    async function open(next) {
      if (!live() || !next && (request || pending)) return;
      const background = Boolean(next);
      next ??= latest;
      pending?.abort();
      retry = checkAfterRead = false;
      const operation = pending = new AbortController();
      const active = () => live() && node.isConnected && !operation.signal.aborted &&
        (pending === operation || request === operation);
      const readSignal = AbortSignal.any([signal, operation.signal]);
      details.hidden = false;
      title.setAttribute('aria-expanded', 'true');
      const feedback = make('p', 'pins-status', 'Loading…');
      feedback.setAttribute('role', 'status');
      if (!request) details.replaceChildren(feedback);
      try {
        const piece = await pinContent({ doc, pin: next, topicId, workspaceId, session,
          read: (name, args) => read(name, args, readSignal, background ? 'background' : undefined),
          alive: active, signal: readSignal });
        if (!active()) { piece?.dispose?.(); return; }
        if (!piece) return;
        if (checkAfterRead && piece.hasFiles) {
          piece.dispose?.();
          return open(latest);
        }
        const same = request && piece.version != null && piece.version === version && contentKey(pin) === contentKey(next);
        if (same) { operation.abort(); return; }
        // Commit heading and body together. The last good content and its
        // controls remain live until this replacement has actually arrived.
        const restore = background && anchorBelow(node);
        releaseBody();
        request = operation;
        version = piece.version;
        hasFiles = piece.hasFiles;
        updateHeading();
        if (piece.fullTitle) title.textContent = piece.fullTitle;
        dispose = piece.dispose;
        const focused = details.contains(doc.activeElement);
        details.replaceChildren(...piece.nodes);
        handOffLinks(details);
        if (focused) title.focus({ preventScroll: true });
        node.classList.toggle('with-table', markTableCells(details));
        if (details.querySelector('iframe.html-frame')) {
          details.dataset.loadingFrame = '';
          details.prepend(feedback);
          const finish = () => {
            if (details.querySelector('iframe.html-frame:not([style])')) return;
            frameWatcher.disconnect();
            // A height report confirms the sandbox laid out the piece.
            // Keep the loading cover through the next compositor frame.
            reveal = requestAnimationFrame(() => {
              reveal = requestAnimationFrame(() => {
                if (!active()) return;
                delete details.dataset.loadingFrame;
                feedback.remove();
              });
            });
          };
          frameWatcher = new MutationObserver(finish);
          frameWatcher.observe(details, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
          finish();
        }
        updateTarget = piece.update;
        updateControl();
        if (restore) restore();
      } catch (error) {
        if (active()) {
          // Retry on the next confirmation even if this kind has no
          // body revision in the summary. Keep the old copy usable.
          retry = true;
          if (!request) explain(error, feedback);
        }
      } finally {
        if (pending === operation) pending = null;
      }
    }
    if (!pin.gone && !pin.moved && size === 'large' && desktop.matches) {
      controls.append(click('Keep beside the chat', () => showBeside(pin)));
    }
    const source = sourceButton(pin);
    if (source) controls.append(source);
    const unpin = click('Unpin', () => void setPin(pin, false, unpin, cardStatus));
    controls.append(unpin);
    node.addEventListener('pin-close', close);
    return { node, open, patch, get pin() { return pin; } };
  }

  // Only the open page and the explicitly chosen side card need bodies.
  // Visibility opens a card once. A later side-row selection can reopen
  // it after a manual collapse, without replacing an existing body.
  const cards = new Map();
  const visible = new IntersectionObserver(entries => {
    for (const { isIntersecting, target } of entries) {
      const item = cards.get(target.dataset.pin);
      if (host.hidden || !isIntersecting || item?.node !== target) continue;
      visible.unobserve(target);
      void item.open();
    }
  }, { root: host });
  function focus(key) {
    const item = cards.get(key);
    if (!item) return;
    visible.unobserve(item.node);
    void item.open();
    item.node.scrollIntoView({ block: 'center' });
    item.node.querySelector('.pins-piece-name').focus({ preventScroll: true });
  }
  const deferred = new Set();
  function retire(node) {
    visible.unobserve(node);
    cards.delete(node.dataset.pin);
    release(node);
    node.remove();
  }
  // Core omits a message's sent time after withdrawal or removal. Never
  // retain the previously readable body while checking its replacement.
  function retired(old, pin) {
    return !pin || pin.moved !== old.moved || pin.gone !== old.gone || pin.root_id !== old.root_id ||
      pin.destination?.id !== old.destination?.id || pin.kind === 'message' && pin.sent_ms !== old.sent_ms;
  }
  function update(pieces, hits = new Set()) {
    pins = pieces;
    if (besidePin) {
      const selected = pins.find(pin => pinKey(pin) === besidePin);
      if (retired(besideCard.pin, selected)) clearSide(host.hidden && side.contains(doc.activeElement));
      else {
        besideCard.patch(selected, hits);
        updateSwitches();
      }
    }
    for (const kind of hits) deferred.add(kind);
    // Never cache a retired piece or keep its controls after a move.
    const next = new Map(pins.map(pin => [pinKey(pin), pin]));
    for (const [key, item] of cards) {
      const pin = next.get(key);
      if (retired(item.pin, pin) || host.hidden && item.pin.title !== pin.title &&
          ['cover', 'dossier'].includes(pin.kind)) retire(item.node);
    }
    if (host.hidden) return;
    add.disabled = false;
    if (status.textContent === 'Opening…' || status.textContent === 'Nothing pinned here yet.' || !pins.length) {
      tell(pins.length ? '' : 'Nothing pinned here yet.');
    }
    syncPins(grid, pins, (pin, node) => {
      if (node) {
        cards.get(node.dataset.pin).patch(pin, deferred);
        return node;
      }
      const item = card(pin, 'large');
      cards.set(item.node.dataset.pin, item);
      visible.observe(item.node);
      return item.node;
    });
    deferred.clear();
  }

  async function setPin(pin, pinned, button, feedback = status) {
    if (!live() || button.disabled) return;
    const target = pinTarget(topicId, pin), args = { kind: pin.kind, pinned };
    const { authority_id, authority_epoch } = bootstrap.authority;
    const authority = { authority_id, authority_epoch };
    const key = JSON.stringify([bootstrap.instance_id, bootstrap.actor, authority, target, args]);
    const request = attempts.get(key) ?? { v: 1, instance_id: bootstrap.instance_id, kind: 'topic_pin.set',
      operation_id: crypto.randomUUID(), target, args, expected: { authority } };
    button.disabled = true;
    attempts.set(key, request);
    try {
      const order = pinAttempt(request);
      const receipt = await api.command(request, { signal, whileBusy: live });
      if (receipt?.operation_id !== request.operation_id || receipt.instance_id !== request.instance_id ||
          receipt.kind !== request.kind || !receipt.recorded) throw Error('The pin change is unconfirmed. Press again to check it.');
      attempts.delete(key);
      if (!live()) return;
      if (receipt.status !== 'committed' || Object.entries({ ...target, ...args })
        .some(([field, value]) => receipt.result?.[field] !== value)) throw Error('The pin change was refused.');
      if (!pinned && besidePin === pinKey(pin)) clearSide(host.hidden);
      if (pinned && addList.contains(button)) closeAdd();
      confirmed(pin, pinned, order);
      if (!host.hidden) add.focus({ preventScroll: true });
    } catch (error) {
      if (live()) explain(error, feedback);
    } finally { button.disabled = false; }
  }

  function closeAdd() {
    choosing?.abort();
    choosing = null;
    addList.hidden = true;
    addList.replaceChildren();
    add.setAttribute('aria-expanded', 'false');
  }

  async function showAdd() {
    if (choosing) return closeAdd();
    const visit = choosing = new AbortController();
    const active = () => choosing === visit && live();
    addList.hidden = false;
    add.setAttribute('aria-expanded', 'true');
    try {
      const answer = await read('topic_messages', { topic_id: topicId, direction: 'before', limit: 24 }, visit.signal);
      if (!active()) return;
      if (!Array.isArray(answer.items) || answer.topic_id != null && answer.topic_id !== topicId) {
        throw Error('Couldn’t read the topic.');
      }
      const existing = new Set(pins.map(pinKey));
      const offer = (pin, words) => {
        if (!existing.has(pinKey(pin))) addList.append(click(words, event => void setPin(pin, true, event.currentTarget)));
      };
      for (const item of answer.items) {
        if (item.topic_id !== topicId || item.withheld || item.whisper || item.removal || item.withdrawal || item.acts?.trashed) continue;
        const label = inlineWords(item.body || '').trim().split('\n')[0].slice(0, 90) || 'Message';
        const root_id = item.stack_position?.root_id;
        offer({ kind: 'message', id: item.id, root_id, title: label, sent_ms: item.sent_ms, edited_ms: item.edited_ms }, label);
        if (item.stack_position?.root_id === item.id && item.stack_position.cover) {
          offer({ kind: 'cover', id: item.id, root_id, title: item.stack_position.name?.text || label }, 'Cover · ' + (item.stack_position.name?.text || label));
        }
        for (const file of item.attachments ?? []) {
          if (file.removal) continue;
          const kind = file.inline && file.content_type?.startsWith('image/') ? 'picture' : 'file';
          offer({ kind, id: item.id, root_id, attachment_id: file.id, title: file.name, attachment: file,
            source_ref: { kind: 'message', id: item.id } }, file.name);
        }
      }
      const scopes = [{ kind: 'topic', id: topicId }, { kind: 'workspace', id: workspaceId }];
      const pages = await Promise.allSettled(scopes.map(owner_scope =>
        read('memory_items', { owner_scope, limit: 16 }, visit.signal)));
      if (!active()) return;
      for (const [index, result] of pages.entries()) {
        if (result.status !== 'fulfilled') continue;
        for (const item of result.value.items ?? []) {
          const scope = scopes[index];
          if (item.draft || item.withheld || item.owner_scope?.kind !== scope.kind || item.owner_scope.id !== scope.id) continue;
          offer({ kind: 'page', id: item.id, title: item.title, scope_kind: scope.kind, scope_id: scope.id,
            revision: item.revision }, item.title || 'Untitled page');
        }
      }
      if (!addList.childNodes.length) tell('No other recent pieces to pin.', addList);
      else addList.querySelector('button').focus();
    } catch (error) { if (active()) explain(error, addList); }
  }

  function updateTopic() {
    path.textContent = doc.getElementById('topic-path').textContent;
    title.textContent = doc.getElementById('topic-title').textContent;
    summary.textContent = holder.querySelector('.topic-summary').textContent;
  }
  function show(cached, { focusTitle = false } = {}) {
    updateTopic();
    title.id = 'pins-topic-title';
    // Reserve the exact height of the tabs while the feed remains mounted.
    holder.style.height = holder.getBoundingClientRect().height + 'px';
    header.append(tabs);
    feed.disabled = false;
    feed.removeAttribute('aria-current');
    entry.setAttribute('aria-current', 'page');
    entry.setAttribute('aria-expanded', 'true');
    entry.disabled = true;
    behind = [...page.children].filter(node => node.tagName !== 'HEADER' && node !== host &&
      node.id !== 'for-you' && !node.inert);
    for (const node of behind) node.inert = true;
    doc.documentElement.classList.add('show-pins');
    host.hidden = false;
    host.scrollTop = 0;
    // Reload restores a page. Keep the focus ring off the inactive Feed tab.
    if (focusTitle) {
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
    } else feed.focus({ preventScroll: true });
    if (cached) update(cached, new Set(['reopen']));
    else {
      add.disabled = true;
      tell('Opening…');
    }
  }

  function hide() {
    if (host.hidden) return;
    host.hidden = true;
    doc.documentElement.classList.remove('show-pins');
    title.removeAttribute('id');
    for (const node of behind) node.inert = false;
    behind = null;
    holder.append(tabs);
    holder.style.removeProperty('height');
    feed.setAttribute('aria-current', 'page');
    feed.disabled = true;
    entry.disabled = false;
    entry.removeAttribute('aria-current');
    entry.setAttribute('aria-expanded', 'false');
    closeAdd();
  }
  desktop.addEventListener('change', () => { if (!desktop.matches) clearSide(false); }, { signal });
  const cover = new MutationObserver(() => {
    if (page.hasAttribute('data-cover-side')) clearSide(false);
  });
  cover.observe(page, { attributes: true, attributeFilter: ['data-cover-side'] });
  signal.addEventListener('abort', () => {
    hide();
    cover.disconnect();
    visible.disconnect();
    cards.clear();
    reset(grid);
    reset(sideContent);
    host.replaceChildren();
    side.remove();
    delete page.dataset.pinsBeside;
  }, { once: true });
  return { show, hide, update, updateTopic, focus };
}

import { checkedView } from '../../web/freshness.mjs';
import { inlineWords } from '../../web/message-format.mjs';
import { pinUpdateButton } from '../../web/cover-refresh.mjs';
import { pinContent, pinTarget } from './pin-content.mjs';
import { pinKey, pinTime } from './pins-load.mjs';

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
  navigate, load, mountPhoneNav, close, searchSignal }) {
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
  const read = async (name, args, readSignal = signal) => checkedView(
    await api.view(name, args, { signal: readSignal, whileBusy: live }), bootstrap.instance_id);
  let pins = [], besidePin, behind, choosing;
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
    besidePin = null;
    reset(sideContent);
    place.paint(() => {
      side.hidden = true;
      delete page.dataset.pinsBeside;
    });
    if (focus) entry.focus({ preventScroll: true });
  }

  function showBeside(pin, nextFocus) {
    if (!desktop.matches || !live()) return;
    if (!host.hidden) return close(() => showBeside(pin, nextFocus));
    besidePin = pinKey(pin);
    if (page.hasAttribute('data-cover-side')) page.querySelector('#cover-side button')?.click();
    reset(sideContent);
    place.paint(() => {
      side.hidden = false;
      page.dataset.pinsBeside = '';
    });
    switches.replaceChildren(...pins.filter(piece => pinKey(piece) !== besidePin && !piece.gone && !piece.moved)
      .map(piece => click(piece.title || 'Pinned piece', event => showBeside(piece, event.currentTarget))));
    const item = card(pin, 'side');
    sideContent.append(item.node);
    void item.open();
    if (nextFocus) item.node.querySelector('.pins-piece-name').focus({ preventScroll: true });
    else showThreads.focus({ preventScroll: true });
  }

  function sourceButton(pin) {
    if (pin.moved && pin.destination) return click('Its thread', () => navigate(pin.destination.id, pin.id));
    if (!pin.moved && pin.root_id) return click('Its thread', () => navigate(topicId, pin.root_id));
    return null;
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
    const time = pinTime(pin, doc);
    if (time) line.append(time);
    node.append(line);
    details.hidden = true;
    title.setAttribute('aria-expanded', 'false');
    node.append(details, controls);
    let request, dispose, frameWatcher, reveal;
    const cardStatus = make('p', 'pins-status');
    cardStatus.setAttribute('role', 'status');
    node.append(cardStatus);
    function close() {
      request?.abort();
      request = null;
      frameWatcher?.disconnect();
      cancelAnimationFrame(reveal);
      delete details.dataset.loadingFrame;
      dispose?.();
      dispose = null;
      details.replaceChildren();
      details.hidden = true;
      title.setAttribute('aria-expanded', 'false');
      controls.querySelector('.topic-pin-update')?.remove();
    }
    async function open() {
      if (!live() || request) return;
      const operation = request = new AbortController();
      const active = () => live() && node.isConnected && request === operation && !operation.signal.aborted;
      const readSignal = AbortSignal.any([signal, operation.signal]);
      details.hidden = false;
      title.setAttribute('aria-expanded', 'true');
      const feedback = make('p', 'pins-status', 'Loading…');
      feedback.setAttribute('role', 'status');
      details.replaceChildren(feedback);
      try {
        const piece = await pinContent({ doc, pin, topicId, workspaceId, session,
          read: (name, args) => read(name, args, readSignal), alive: active, signal: readSignal });
        if (!active()) { piece?.dispose?.(); return; }
        if (!piece) return;
        dispose = piece.dispose;
        details.replaceChildren(...piece.nodes);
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
        if (piece.update) {
          const update = pinUpdateButton(doc, piece.update, pin.kind === 'cover', null, active);
          if (update) controls.prepend(update);
        }
      } catch (error) {
        if (active()) explain(error, feedback);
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
    return { node, open };
  }

  // Only the open page and the explicitly chosen side card need bodies.
  // Visibility opens a card once. A later side-row selection can reopen
  // it after a manual collapse, without replacing an existing body.
  const cards = new Map();
  const visible = new IntersectionObserver(entries => {
    for (const { isIntersecting, target } of entries) {
      const item = cards.get(target.dataset.pin);
      if (!isIntersecting || item?.node !== target) continue;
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
  function update(pieces) {
    pins = pieces;
    if (host.hidden) return;
    add.disabled = false;
    tell(pins.length ? '' : 'Nothing pinned here yet.');
    reset(grid);
    visible.disconnect();
    cards.clear();
    for (const pin of pins) {
      const item = card(pin, 'large');
      grid.append(item.node);
      cards.set(item.node.dataset.pin, item);
      visible.observe(item.node);
    }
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
      const receipt = await api.command(request, { signal, whileBusy: live });
      if (receipt?.operation_id !== request.operation_id || receipt.instance_id !== request.instance_id ||
          receipt.kind !== request.kind || !receipt.recorded) throw Error('The pin change is unconfirmed. Press again to check it.');
      attempts.delete(key);
      if (!live()) return;
      if (receipt.status !== 'committed' || Object.entries({ ...target, ...args })
        .some(([field, value]) => receipt.result?.[field] !== value)) throw Error('The pin change was refused.');
      if (!pinned && besidePin === pinKey(pin)) clearSide(host.hidden);
      if (pinned && addList.contains(button)) closeAdd();
      await load();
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
        offer({ kind: 'message', id: item.id }, label);
        if (item.stack_position?.root_id === item.id && item.stack_position.cover) {
          offer({ kind: 'cover', id: item.id }, 'Cover · ' + (item.stack_position.name?.text || label));
        }
        for (const file of item.attachments ?? []) {
          if (file.removal) continue;
          const kind = file.inline && file.content_type?.startsWith('image/') ? 'picture' : 'file';
          offer({ kind, id: item.id, attachment_id: file.id }, file.name);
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
          offer({ kind: 'page', id: item.id }, item.title || 'Untitled page');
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
  function show({ focusTitle = false } = {}) {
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
    add.disabled = true;
    tell('Opening…');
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
    visible.disconnect();
    cards.clear();
    reset(grid);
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
    reset(sideContent);
    host.replaceChildren();
    side.remove();
    delete page.dataset.pinsBeside;
  }, { once: true });
  return { show, hide, update, updateTopic, focus };
}

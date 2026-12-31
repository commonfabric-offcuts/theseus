import { handOffLinks } from './full-app-links.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { inlineNodes, inlineWords } from '../../web/message-format.mjs';
import { pinUpdateButton } from '../../web/cover-refresh.mjs';
import { pinContent, pinKey, pinTarget } from './pin-content.mjs';

const date = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const attempts = new Map();
let style;

function loadStyle(doc) {
  return style ??= new Promise((resolve, reject) => {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./pinned-pieces.css', import.meta.url);
    link.onload = resolve;
    link.onerror = () => { style = null; link.remove(); reject(Error('Pinned pieces styles unavailable.')); };
    doc.head.append(link);
  });
}

export function mountPins({ page, rail, entry, signal, session, topicId, workspaceId, place, current,
  navigate, initialPins, compactOpen, remember, onSummary, mountPhoneNav, cancelPendingSearch }) {
  const doc = page.ownerDocument, { api, bootstrap } = session;
  const desktop = doc.defaultView.matchMedia('(min-width: 1200px) and (min-height: 640px)');
  const smallButton = rail.querySelector('[data-pins="small"]');
  const list = rail.querySelector('#pins-list');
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
  let pins = initialPins ?? [], compact = compactOpen, galleryOpener, besideOpener, besidePin, listVersion = 0;
  let forYouPlace, feedTab, searchScope;
  const forYou = doc.getElementById('for-you');
  const dialog = make('dialog', 'pins-gallery');
  dialog.id = 'pins-gallery';
  dialog.setAttribute('aria-labelledby', 'pins-heading');
  entry.setAttribute('aria-controls', dialog.id);
  entry.setAttribute('aria-expanded', 'false');
  const toolbar = make('header', 'pins-bar'), heading = make('h2', null, 'Pinned pieces');
  heading.id = 'pins-heading';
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
  const feed = click('Open the topic here', closeGallery);
  const add = click('Add', () => void showAdd());
  add.setAttribute('aria-expanded', 'false');
  toolbar.append(heading, feed, add);
  mountPhoneNav(dialog, afterClose => {
    dialog.addEventListener('close', afterClose, { once: true, signal });
    closeGallery();
  }, signal, { dialog, searchSignal: () => searchScope.signal });
  dialog.append(toolbar, status, addList, grid);
  page.append(dialog, side);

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
    if (focus) (besideOpener?.isConnected ? besideOpener : smallButton).focus({ preventScroll: true });
  }

  function showBeside(pin, nextFocus) {
    if (!desktop.matches || !live()) return;
    if (side.hidden) besideOpener = galleryOpener;
    besidePin = pinKey(pin);
    if (dialog.open) closeGallery();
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
      if (size === 'small') void showGallery(title, pinKey(pin));
      else if (details.hidden) void open();
      else close();
    }, 'pins-piece-name');
    node.dataset.pin = pinKey(pin);
    line.append(title);
    if (Number.isSafeInteger(pin.pinned_ms)) {
      const time = make('time', null, date.format(pin.pinned_ms));
      time.dateTime = new Date(pin.pinned_ms).toISOString();
      line.append(time);
    }
    const summary = size === 'small' && pin.excerpt ? make('div', 'pins-excerpt') : null;
    if (summary) {
      summary.append(...inlineNodes(pin.excerpt, { doc }));
      handOffLinks(summary);
    }
    node.append(line);
    if (summary) node.append(summary);
    details.hidden = true;
    if (size === 'small') title.setAttribute('aria-haspopup', 'dialog');
    else title.setAttribute('aria-expanded', 'false');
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
      if (size !== 'small') title.setAttribute('aria-expanded', 'false');
      controls.querySelector('.topic-pin-update')?.remove();
    }
    async function open() {
      if (!live() || request) return;
      const operation = request = new AbortController();
      const active = () => live() && node.isConnected && request === operation && !operation.signal.aborted;
      const readSignal = AbortSignal.any([signal, operation.signal]);
      details.hidden = false;
      if (size !== 'small') title.setAttribute('aria-expanded', 'true');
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
        handOffLinks(details);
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
        if (piece.update && size !== 'small') {
          const update = pinUpdateButton(doc, piece.update, pin.kind === 'cover', null, active);
          if (update) controls.prepend(update);
        }
      } catch (error) {
        if (active()) explain(error, feedback);
      }
    }
    if (size !== 'small') {
      if (!pin.gone && !pin.moved && size === 'large' && desktop.matches) {
        controls.append(click('Keep beside the chat', () => showBeside(pin)));
      }
      const source = sourceButton(pin);
      if (source) controls.append(source);
      const unpin = click('Unpin', () => void setPin(pin, false, unpin, cardStatus));
      controls.append(unpin);
    }
    node.addEventListener('pin-close', close);
    return { node, open, summary };
  }

  // Closed rail rows keep their names visible. Preview bodies and media are
  // opened explicitly, or as their cards come into view on the large page.
  const showVisible = (entries, observer) => {
    for (const item of entries) if (item.isIntersecting) {
      observer.unobserve(item.target);
      item.target.dispatchEvent(new Event('pin-visible'));
    }
  };
  const visible = new IntersectionObserver(showVisible, { root: dialog });
  const visibleRail = new IntersectionObserver(showVisible, { root: rail });
  const layout = () => {
    smallButton.setAttribute('aria-expanded', String(compact));
    entry.textContent = pins.length ? 'Pinned ' + pins.length : 'Pinned';
    heading.textContent = pins.length === 1 ? '1 pinned piece' : pins.length + ' pinned pieces';
    reset(list);
    visibleRail.disconnect();
    if (!pins.length && compact) list.append(make('p', 'pins-status', 'Nothing pinned here yet.'));
    for (const pin of pins) {
      const item = card(pin, 'small');
      if (item.summary) item.summary.hidden = !compact;
      list.append(item.node);
      if (compact) {
        item.node.addEventListener('pin-visible', () => {
          if (item.summary) item.summary.hidden = true;
          void item.open();
        }, { once: true });
        visibleRail.observe(item.node);
      }
    }
    if (!pins.length) rail.style.minHeight = '';
    rail.dispatchEvent(new Event('pins-layout'));
    if (!dialog.open) return;
    reset(grid);
    visible.disconnect();
    for (const pin of pins) {
      const item = card(pin, 'large');
      grid.append(item.node);
      item.node.addEventListener('pin-visible', () => void item.open(), { once: true });
      visible.observe(item.node);
    }
  };

  async function load() {
    const version = ++listVersion;
    const answer = await read('topic_pins', { topic_id: topicId });
    if (!live() || version !== listVersion) return;
    if (answer.topic_id !== topicId || !Array.isArray(answer.pins)) throw Error('Pins could not be verified for this topic.');
    pins = answer.pins;
    onSummary(pins);
    if (dialog.open) tell(pins.length ? '' : 'Nothing pinned here yet.');
    layout();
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
      if (!pinned && besidePin === pinKey(pin)) clearSide(!dialog.open);
      if (pinned) { addList.hidden = true; add.setAttribute('aria-expanded', 'false'); }
      await load();
      if (dialog.open) (pinned ? add : feed).focus({ preventScroll: true });
    } catch (error) {
      if (live()) explain(error, feedback);
    } finally { button.disabled = false; }
  }

  async function showAdd() {
    addList.hidden = !addList.hidden;
    add.setAttribute('aria-expanded', String(!addList.hidden));
    addList.replaceChildren();
    if (addList.hidden) return;
    try {
      const answer = await read('topic_messages', { topic_id: topicId, direction: 'before', limit: 24 });
      if (!live() || !dialog.open || addList.hidden) return;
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
        read('memory_items', { owner_scope, limit: 16 })));
      if (!live() || !dialog.open || addList.hidden) return;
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
    } catch (error) { explain(error, addList); }
  }

  function closeGallery() {
    searchScope?.abort();
    dialog.close();
  }

  async function showGallery(opener, focusKey) {
    if (dialog.open || !live()) return;
    cancelPendingSearch();
    searchScope?.abort();
    searchScope = new AbortController();
    galleryOpener = opener;
    tell('Opening…');
    const edge = entry.getBoundingClientRect().bottom;
    dialog.style.setProperty('--pins-top', edge > 40 && edge < window.innerHeight / 2 ? edge + 'px' : '0px');
    entry.setAttribute('aria-expanded', 'true');
    entry.setAttribute('aria-current', 'page');
    feedTab = entry.parentElement.querySelector('.open-feed[aria-current]');
    feedTab?.removeAttribute('aria-current');
    page.dataset.pinsGallery = '';
    if (forYou && !forYou.hidden) {
      forYouPlace = forYou.nextSibling;
      dialog.append(forYou);
    }
    dialog.showModal();
    feed.focus({ preventScroll: true });
    try {
      await load();
      if (!dialog.open || !live()) return;
      if (focusKey) {
        const title = [...grid.children].find(node => node.dataset.pin === focusKey)?.querySelector('.pins-piece-name');
        title?.focus();
      }
    } catch (error) { explain(error); }
  }

  function restoreFeed() {
    delete page.dataset.pinsGallery;
    entry.removeAttribute('aria-current');
    feedTab?.setAttribute('aria-current', 'page');
    feedTab = null;
    rail.dispatchEvent(new Event('pins-layout'));
    if (forYou?.parentNode === dialog) page.insertBefore(forYou, forYouPlace ?? null);
  }
  dialog.addEventListener('cancel', () => searchScope?.abort(), { signal });
  dialog.addEventListener('close', () => {
    restoreFeed();
    entry.setAttribute('aria-expanded', 'false');
    visible.disconnect();
    reset(grid);
    addList.hidden = true;
    add.setAttribute('aria-expanded', 'false');
    if (live() && side.hidden) {
      const opener = galleryOpener?.isConnected && !galleryOpener.hidden ? galleryOpener : smallButton;
      opener.focus({ preventScroll: true });
    }
  });
  desktop.addEventListener('change', () => { if (!desktop.matches) clearSide(false); }, { signal });
  const cover = new MutationObserver(() => {
    if (page.hasAttribute('data-cover-side')) clearSide(false);
  });
  cover.observe(page, { attributes: true, attributeFilter: ['data-cover-side'] });
  const railSize = new ResizeObserver(() => {
    const height = rail.getBoundingClientRect().height;
    if (height > 0) remember(height, compact);
  });
  railSize.observe(rail);
  if (initialPins) layout();
  signal.addEventListener('abort', () => {
    searchScope?.abort();
    visible.disconnect();
    visibleRail.disconnect();
    cover.disconnect();
    railSize.disconnect();
    restoreFeed();
    for (const host of [list, grid, sideContent]) reset(host);
    dialog.remove();
    entry.removeAttribute('aria-controls');
    entry.removeAttribute('aria-expanded');
    side.remove();
    delete page.dataset.pinsBeside;
    smallButton.setAttribute('aria-expanded', 'false');
  }, { once: true });

  return { update(pieces) { pins = pieces; layout(); }, async toggle(button) {
    await loadStyle(doc);
    if (!live()) return;
    if (button.dataset.pins === 'small') {
      compact = !compact;
      rail.style.minHeight = '';
      tell('');
      layout();
      if (compact && !initialPins) await load();
      return;
    }
    await showGallery(button);
  } };
}

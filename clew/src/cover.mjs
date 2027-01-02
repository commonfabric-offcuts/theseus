import { handOffLinks } from './full-app-links.mjs';
import { clewRequest } from './refresh-action.mjs';
import { configureCoverRefresh } from '../../web/cover-refresh.mjs';
import { formatNodes, inlineNodes } from '../../web/message-format.mjs';
import { coverPosition, revealSection } from './cover-position.mjs';
import { coverContent } from './cover-content.mjs';
import { messageWriter } from '../../web/message-attribution.mjs';
import { dayStart, shownTime, spokenTime } from '../../web/times.mjs';

const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
function add(parent, tag, name, words) {
  const node = parent.ownerDocument.createElement(tag);
  if (name) node.className = name;
  if (words) node.textContent = words;
  if (tag === 'button') node.type = 'button';
  parent.append(node);
  return node;
}

function sections(bar, tabs, selected, remember) {
  const doc = bar.ownerDocument;
  const list = add(bar, 'div', 'cover-tabs');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', 'Cover sections');
  const panel = add(bar.parentNode, 'div', 'cover-detail');
  panel.id = 'cover-section';
  panel.tabIndex = 0;
  panel.setAttribute('role', 'tabpanel');
  const buttons = tabs.map(({ key, label }, i) => {
    const button = add(list, 'button', '', label);
    button.setAttribute('role', 'tab');
    button.id = 'cover-tab-' + key;
    button.setAttribute('aria-controls', panel.id);
    button.onclick = () => show(button.getAttribute('aria-selected') === 'true' ? -1 : i, i);
    button.onkeydown = event => {
      const n = tabs.length;
      const to = { Home: 0, End: n - 1, ArrowRight: (i + 1) % n, ArrowLeft: (i + n - 1) % n }[event.key];
      if (!Number.isInteger(to)) return;
      event.preventDefault();
      show(to);
      buttons[to].focus({ preventScroll: true });
    };
    return button;
  });
  function show(index, focus = Math.max(0, index)) {
    const button = buttons[index];
    buttons.forEach((node, i) => {
      node.setAttribute('aria-selected', String(i === index));
      node.tabIndex = i === focus ? 0 : -1;
    });
    panel.hidden = !button;
    if (!button) {
      panel.removeAttribute('aria-labelledby');
      panel.replaceChildren();
      remember(undefined);
      return;
    }
    panel.setAttribute('aria-labelledby', button.id);
    panel.replaceChildren(...formatNodes(tabs[index].text, { doc }));
    handOffLinks(panel);
    remember(tabs[index].key);
    if (!bar.parentNode.hidden) revealSection(bar.parentNode);
  }
  show(tabs.findIndex(tab => tab.key === selected));
}

function draw(surface, content, cover, credit, request, selected, remember) {
  const doc = surface.ownerDocument;
  const { kind, done, stands, now, next, tabs } = content;
  if (kind || done) {
    const line = add(surface, 'div', 'cover-done');
    if (kind) add(line, 'strong', '', kind);
    if (done) line.append(...inlineNodes(done, { doc }));
  }
  if (stands) add(surface, 'div', 'cover-stands').append(...formatNodes(stands, { doc }));
  if (now || next) {
    const steps = add(surface, 'div', 'cover-steps');
    for (const [label, value] of [['Now', now], ['Next', next]]) {
      if (!value) continue;
      const item = add(steps, 'div', 'cover-' + label.toLowerCase());
      add(item, 'strong', '', label);
      item.append(...inlineNodes(value, { doc }));
    }
  }
  handOffLinks(surface);
  const bar = add(surface, 'div', 'cover-bar');
  if (tabs.length) sections(bar, tabs, selected, remember);
  const source = add(bar, 'span', 'cover-source');
  if (credit) {
    const stamp = add(source, 'span', 'cover-credit', credit);
    if (Number.isSafeInteger(cover.at_ms)) stamp.append(', ' + time.format(cover.at_ms));
  }
  if (!request) return;
  const button = add(source, 'button', 'cover-refresh');
  const status = add(bar, 'span', 'cover-error');
  status.setAttribute('role', 'status');
  const paint = (nextRequest = request) => {
    request = nextRequest;
    const { pending, busy, error } = request.state();
    button.disabled = pending || busy;
    button.textContent = busy ? 'Requesting…' : pending ? 'Requested' : 'Refresh';
    status.textContent = error;
  };
  button.onclick = async () => {
    const sent = request.send();
    paint();
    await sent;
    paint();
  };
  paint();
  return paint;
}

export function mountCover(doc, signal, { api, bootstrap, refresh, place, statusLine }) {
  const surface = doc.getElementById('thread-cover');
  const info = doc.getElementById('thread-info');
  const held = doc.getElementById('held'), title = doc.getElementById('thread-title');
  const topic = held.querySelector('.held-topic'), name = held.querySelector('.held-title');
  const started = info.querySelector('[data-thread-started]'), people = info.querySelector('[data-thread-people]');
  const count = info.querySelector('[data-thread-count]');
  let infoThread, infoNames, infoSizes;
  const position = coverPosition(doc, signal, place, surface, held, name, title, info, () => Boolean(infoThread), () => {
    const items = infoThread.messages;
    const root = items.find(item => item.id === infoThread.id);
    const writers = new Set(items.filter(item => !item.removal && !item.withheld).map(messageWriter));
    const total = infoSizes?.get(infoThread.id);
    const latest = items.reduce((last, item) => Math.max(last, item.sent_ms), 0);
    const person = id => id === bootstrap.actor ? 'You' : infoNames(id);
    const when = root && dayStart(root.sent_ms) === dayStart(Date.now()) ? 'today at ' : '';
    started.textContent = root && !root.removal && !root.withheld
      ? person(messageWriter(root)) + ', ' + when + shownTime(root.sent_ms) : 'Unavailable';
    const names = [...writers].map(person).join(', ');
    const incomplete = total > items.length;
    people.textContent = names ? names + (incomplete ? ' and others' : '') : 'Unavailable';
    count.textContent = (Number.isFinite(total) ? Math.max(total, items.length) : items.length + (total === Infinity ? '+' : '')) +
      (latest > 0 ? ', last one ' + spokenTime(latest, 'at') : '');
  }, observe);
  let active, selected, key, statusKey, paintRequest;
  configureCoverRefresh(() => ({ api, bootstrap, changed: () => { if (!signal.aborted) refresh(); } }));
  const header = doc.querySelector('#clew > header');
  const titleRow = doc.getElementById('thread-head');
  const desktop = doc.defaultView.matchMedia('(min-width: 1200px) and (min-height: 640px)');
  const phone = doc.defaultView.matchMedia('(max-width: 760px)');
  const titleWords = [title.firstElementChild, name.firstElementChild];
  function caretAfterWords(words) {
    if (!desktop.matches) return;
    const bounds = words.getBoundingClientRect();
    if (!bounds.width) return;
    const range = doc.createRange();
    range.selectNodeContents(words);
    const text = range.getBoundingClientRect();
    // Leave the caret at the edge when the last line is clipped. Otherwise
    // follow the last word without changing the wrapping or the hit area.
    let offset = 0;
    if (text.bottom <= bounds.bottom + 1) {
      const rects = [...range.getClientRects()].filter(box => box.width && box.bottom > text.bottom - 1);
      const end = Math.max(bounds.left, ...rects.map(box => box.right));
      offset = Math.min(0, end - bounds.right);
    }
    words.parentElement.style.setProperty('--caret-offset', offset + 'px');
  }
  let observer;
  function observe() {
    observer?.disconnect();
    const height = header.getBoundingClientRect().height;
    const top = desktop.matches && !doc.documentElement.hasAttribute('data-shrink') && height < doc.defaultView.innerHeight / 2 ? Math.ceil(height) : 0;
    const early = top > 0 || phone.matches;
    header.classList.toggle('held-header', !!top);
    header.parentElement.style.setProperty('--held-top', top + 'px');
    observer = new IntersectionObserver((entries, source) => {
      if (source !== observer || !active) return;
      // Rapid title crossings can arrive together. The last one wins.
      const entry = entries.at(-1);
      // On desktop the topic header already covers a partially visible
      // first line. Swap titles at its leading edge without changing flow.
      held.hidden = early ? entry.boundingClientRect.top >= top :
        entry.isIntersecting || entry.boundingClientRect.bottom > 0;
      if (held.hidden) position.atTitle();
    }, { threshold: early ? 1 : 0, rootMargin: '-' + top + 'px 0px 100000px' });
    // The row stays in flow when inline rename clips the title itself.
    if (active) observer.observe(titleRow);
  }
  const resize = new ResizeObserver(observe);
  resize.observe(header);
  let sizes, letters;
  function watchTitleWords() {
    if (!desktop.matches) {
      sizes?.disconnect();
      letters?.disconnect();
      return;
    }
    sizes ??= new ResizeObserver(entries => {
      for (const { target } of entries) caretAfterWords(target);
    });
    letters ??= new MutationObserver(records => {
      for (const { target } of records) caretAfterWords(target);
    });
    for (const words of titleWords) {
      sizes.observe(words);
      letters.observe(words, { childList: true });
    }
  }
  watchTitleWords();
  desktop.addEventListener('change', watchTitleWords, { signal });
  doc.documentElement.addEventListener('readingchoice', event => {
    if (event.detail === 'shrink') observe();
  }, { signal });
  doc.defaultView.addEventListener('resize', observe, { signal });
  const topics = held.querySelector('.held-back');
  topics.onclick = () => {
    const button = doc.querySelector('#phone-nav [aria-controls="topic-panel"]');
    if (button) button.click();
    else doc.defaultView.scrollTo({ top: 0, behavior: 'instant' });
  };
  const clear = () => {
    observer?.disconnect();
    position.inline();
    active = key = selected = statusKey = paintRequest = undefined;
    statusLine.cover(surface, null, null);
    infoThread = infoNames = infoSizes = undefined;
    held.hidden = surface.hidden = true;
    position.describe();
    topic.textContent = name.firstChild.textContent = '';
    surface.replaceChildren();
  };
  signal.addEventListener('abort', () => {
    clear();
    resize.disconnect();
    sizes?.disconnect();
    letters?.disconnect();
    header.classList.remove('held-header');
    header.parentElement.style.removeProperty('--held-top');
    topics.onclick = null;
  }, { once: true });
  return (thread, topicTitle, nameOf, sizes) => {
    if (!thread) return clear();
    if (active !== thread.id) {
      clear();
      active = thread.id;
      observe();
    }
    infoThread = thread;
    infoNames = nameOf;
    infoSizes = sizes;
    if (topic.textContent !== topicTitle) topic.textContent = topicTitle;
    if (name.firstChild.textContent !== thread.title) name.firstChild.textContent = thread.title;
    // A request for the first cover can arrive before there's any text.
    const head = thread.messages[0];
    const source = head.stack_position?.cover_refresh ? head.stack_position : head.id === active && head.acts;
    const cover = thread.cover ?? (source?.cover_refresh && {
      revision: source.cover_revision, refresh: source.cover_refresh, refresh_revision: source.cover_refresh_revision,
    });
    const root = cover?.root_id ?? active;
    const credit = cover?.by && nameOf(cover.by);
    const nextKey = cover && JSON.stringify([root, cover.revision, credit, cover.at_ms,
      cover.stands, cover.birth, cover.sections]);
    const nextStatus = cover && JSON.stringify([cover.refresh_revision, cover.refresh]);
    if (nextKey === key && nextStatus === statusKey) return position.describe();
    statusKey = nextStatus;
    const request = cover && clewRequest(doc, { type: 'cover', id: root, revision: cover.revision,
      refresh: cover.refresh, refresh_revision: cover.refresh_revision });
    if (nextKey === key && paintRequest) {
      paintRequest(request);
      statusLine.cover(surface, root, cover);
      return position.describe();
    }
    key = nextKey;
    paintRequest = undefined;
    // Only restore a control from this cover. A live edit must never
    // take focus from the reply, or carry it across a thread change.
    const focus = surface.contains(doc.activeElement) ? doc.activeElement : null;
    const viewport = surface.closest('#cover-side, #cover-content');
    const scroll = viewport.scrollTop;
    surface.replaceChildren();
    surface.hidden = true;
    const content = cover && coverContent(cover);
    if (content && (content.kind || content.done || content.stands || content.now || content.next || content.tabs.length)) {
      paintRequest = draw(surface, content, cover, credit, request, selected, key => { selected = key; });
    }
    statusLine.cover(surface, root, cover, () => {
      surface.hidden = !surface.childElementCount;
      position.describe();
    });
    surface.hidden = !surface.childElementCount;
    viewport.scrollTop = scroll;
    if (focus) {
      const target = focus.matches('.cover-refresh') ? surface.querySelector('.cover-refresh:enabled')
        : focus.id && doc.getElementById(focus.id);
      (target && surface.contains(target) && !target.hidden ? target : surface).focus({ preventScroll: true });
    }
    position.describe();
  };
}

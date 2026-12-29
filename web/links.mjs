// Web addresses in a message's words become links (docs/links.md). The words
// are drawn as text nodes and anchors, never as markup. Bare links require
// http(s); authored query links may name an existing place in this instance.
// A link to a place in this Theseus opens here,
// through the page's own navigation; any other opens in a new tab. Clicking a
// link is only that: the card, fold or passage around it is not pressed.
// Bare IDs stay text until Core supplies a readable destination and its name.
import { parseRoute, routeHref } from './topic-navigation.mjs';
import { charAt, charBefore, isSpace, isWord } from './characters.mjs';
import { copyLocalFileOnClick } from './local-file-copy.mjs';

// Where an address may start: its scheme. Where one does start, and where it
// ends, is addressAt's to say.
const SCHEME = /https?:\/\//gi;
// What ends an address's run of characters, besides whitespace: an angle
// bracket, a quote mark or an ellipsis.
const STOPS = new Set('<>"\'`“”‘’…');
// Keep the accepted kinds and lengths in step with Core's id_links view.
const ID = /(?:m|t|n|wiki|kp|k)-[0-9a-f]{8,32}/g;
// What an address does not end with: sentence punctuation and the marks a line reads.
const TRAILING = '.,;:!?*_~';
const CLOSERS = { ')': '(', ']': '[', '}': '{' };
const IN_APP = new Set(['root', 'topic', 'workspace', 'conversation', 'pipeline', 'item', 'cards', 'image']);
const tick = (meter, steps) => { if (meter) meter.steps += steps; };

let opener = null, namer = () => null, shareOrigin = null;
// open(route, title, link, writtenQuery): how the page opens one of its own places. Without
// it an in-app link navigates this tab.
export function openLinksWith(open) { opener = open; }
// name(topicId): the topic's name, null when it is unknown or cannot be read,
// or a promise of either.
let listedName = () => null, holdCards = draw => draw();
export function nameTopicsWith(name, listed = () => null, hold = draw => draw()) {
  namer = name;
  listedName = listed;
  holdCards = hold;
}
// The origin a copied link names: the instance's tailnet address when it has
// one, so a link copied on the Mac opens on a phone too. A link naming it is
// one of this Theseus's own places wherever the page is open.
export function shareLinksFrom(origin) { shareOrigin = typeof origin === 'string' && origin ? origin : null; }
// The link to one of this Theseus's places, from any device that reaches the instance.
export const placeLink = route => new URL(routeHref(route), shareOrigin ?? globalThis.location.origin).href;
// The link that opens one message in the Reader.
export const messageLink = (topicId, messageId) => placeLink({ kind: 'topic', id: topicId, message: messageId });
// The message a link names when it is one of this Theseus's own: {topicId, messageId}, or null.
export function messageOf(address) {
  const url = webAddress(String(address), null), route = url && ownPlace(url);
  return route?.kind === 'topic' && route.message ? { topicId: route.id, messageId: route.message } : null;
}
// The link that opens one Notebook page: in the Reader on its topic's page, or
// in place on its outcome's page. scope: the page's owner_scope; revision: a
// number to name that revision, or none for the page as it stands.
export function pageLink(scope, itemId, revision = null) {
  if (!['topic', 'workspace'].includes(scope?.kind)) throw Error('A Notebook page belongs to a topic or an outcome.');
  return placeLink({ kind: scope.kind, id: scope.id, page: itemId, ...(revision === null ? {} : { revision: String(revision) }) });
}

// Sentence punctuation and a mark's closer after an address stay outside it,
// and so does a closing bracket the address did not open: "(see
// https://a.example/x)", "~~see https://a.example/x~~", as GFM's autolinks
// leave them. The brackets are counted once and the counts kept as the end
// moves back.
function trimmed(address, meter) {
  const counts = {};
  for (const char of address) if (char in CLOSERS || '([{'.includes(char)) counts[char] = (counts[char] ?? 0) + 1;
  let end = address.length;
  tick(meter, end);
  for (;;) {
    const last = address[end - 1], pair = CLOSERS[last];
    if (end && (TRAILING.includes(last) || (pair && counts[last] > (counts[pair] ?? 0)))) { if (pair) counts[last]--; end--; }
    else return address.slice(0, end);
  }
}

// address as a web address a link may go to, or null: only http and https,
// with a host. Reading it is counted on meter, a step a character: every
// address a message holds is read here.
function webAddress(address, meter) {
  tick(meter, address.length);
  let url;
  try { url = new URL(address); } catch { return null; }
  return ['http:', 'https:'].includes(url.protocol) && url.hostname ? url : null;
}

// One of this Theseus's own places, or null for anywhere else.
function ownPlace(url) {
  const here = globalThis.location;
  if (!here || ![here.origin, shareOrigin].includes(url.origin) || url.pathname !== '/') return null;
  try { const route = parseRoute(url); return IN_APP.has(route.kind) ? route : null; } catch { return null; }
}

// Where an address could start in text, in order: each place its scheme is written.
export const addressStarts = text => Array.from(String(text ?? '').matchAll(SCHEME), match => match.index);
// A clipped prefix could mean something else. Wait for the whole spelling.
export function bareIds(text, { partial = false, last = -1 } = {}) {
  const ids = [], joins = char => isWord(char) || char === '-';
  for (const { index: start, 0: id } of text.matchAll(ID)) {
    const end = start + id.length;
    if (joins(charBefore(text, start)) || joins(charAt(text, end))) continue;
    if (partial && (end > last || (end === last && text[end] === '…'))) continue;
    const link = { start, end, bare: true };
    // Only a complete topic ID has a known route without the lookup.
    if (id.startsWith('t-') && id.length === 34) {
      link.route = { kind: 'topic', id };
      link.href = routeHref(link.route);
    }
    ids.push(link);
  }
  return ids;
}
// The index of text's last character that is not whitespace, or -1.
export function lastWords(text) {
  let k = text.length - 1;
  while (k >= 0 && isSpace(text[k])) k--;
  return k;
}

// The address whose scheme is at start in text. null when a word runs on
// into it (a letter or digit straight before it), and otherwise {run, link}:
// run, where its run of characters ends, so no address starts again before
// it; link, {start, end, href, route}, or null when the run holds no web
// address. The run ends at whitespace, a stop (STOPS) or the first k for
// which ends(k) is true: a reader of a line's own syntax ends it at what it
// reads there (message-format.mjs). What the run ends with is trimmed (trimmed).
// partial: the text is an excerpt, so an address that runs to its end, or to
// an ellipsis that ends it, may have been cut and is no link; last is the
// text's last character that is not whitespace (lastWords).
export function addressAt(text, start, { ends = () => false, partial = false, last = -1, meter } = {}) {
  if (isWord(charBefore(text, start))) return null;
  let run = start;
  while (run < text.length && !isSpace(text[run]) && !STOPS.has(text[run]) && !ends(run)) run++;
  tick(meter, run - start);
  if (partial && (run > last || (run === last && text[run] === '…'))) return { run, link: null };
  const address = trimmed(text.slice(start, run), meter), url = webAddress(address, meter);
  return { run, link: url ? { start, end: start + address.length, href: url.href, route: ownPlace(url) } : null };
}

// Plain words use the same ID boundaries as formatted messages. Skip the
// whole address run even if the address was invalid or the excerpt cut it.
export function webLinks(text, { partial = false, meter } = {}) {
  const found = [];
  text = String(text ?? '');
  tick(meter, text.length);
  const last = lastWords(text), ids = bareIds(text, { partial, last });
  let after = 0, next = 0;
  for (const start of addressStarts(text)) {
    if (start < after) continue;
    const read = addressAt(text, start, { partial, last, meter });
    if (!read) continue;
    after = read.run;
    while (next < ids.length && ids[next].end <= start) found.push(ids[next++]);
    while (next < ids.length && ids[next].start < after) next++;
    if (read.link) found.push(read.link);
  }
  return found.concat(ids.slice(next));
}

// One cache for the current page, including misses. Coalesce cards drawn
// together and share in-flight reads with later renders of the same IDs.
let lookup = null, peekId = null, proseIds = null, stopLookup = null;
export function resolveIdsWith(read, prose = null, limit = 50) {
  stopLookup?.();
  stopLookup = lookup = peekId = null;
  proseIds = prose;
  if (!read || !Number.isSafeInteger(limit) || limit < 1) return;
  const cache = new Map(), pending = new Map(), controller = new AbortController();
  const { signal } = controller;
  let waiting = [];
  stopLookup = () => {
    controller.abort();
    // Settle both the current read and any chunks it has not started.
    for (const finish of pending.values()) finish(null);
    pending.clear();
    waiting = [];
  };
  async function flush() {
    const all = waiting;
    waiting = [];
    for (let i = 0; i < all.length && !signal.aborted; i += limit) {
      const batch = all.slice(i, i + limit);
      let answers;
      try {
        const rows = await read(batch, signal);
        if (signal.aborted) return;
        answers = new Map(rows.map(row => [row.id, row]));
      } catch {
        if (signal.aborted) return;
        // A failed read is not a cached miss. Retry on the next drawing.
      }
      for (const id of batch) {
        const row = answers?.get(id);
        const route = typeof row?.link === 'string' && row.link.startsWith('?') && writtenLink(row.link)?.route;
        const answer = route && typeof row.title === 'string' && row.title ? { route, title: row.title } : null;
        if (answers) cache.set(id, answer);
        else cache.delete(id);
        // A dropped read leaves an already painted label alone. An
        // authoritative omission restores the original spelling.
        pending.get(id)(answers ? answer : undefined);
        pending.delete(id);
      }
    }
  }
  peekId = id => cache.get(id);
  lookup = id => {
    if (!cache.has(id)) {
      cache.set(id, new Promise(resolve => pending.set(id, resolve)));
      if (!waiting.length) setTimeout(flush, 0);
      waiting.push(id);
    }
    return cache.get(id);
  };
}

// One page can resolve many IDs in the same response. Take one reading
// anchor and measure all affected blocks together, after first paint.
let arriving = [];
function updateCardLabel(node, draw) {
  const block = node.parentElement?.closest?.('#messages .message-preview .md-block');
  if (!block?.isConnected) return draw();
  if (!arriving.length) queueMicrotask(() => {
    const batch = arriving;
    arriving = [];
    const blocks = new Set(batch.map(entry => entry.block).filter(el => el.isConnected));
    if (!blocks.size) return batch.forEach(entry => entry.draw());
    holdCards(() => {
      const sizes = Array.from(blocks, el => [el, el.getBoundingClientRect()]);
      for (const entry of batch) entry.draw();
      // A shorter name must not pull a picture or the next card upward.
      // Let longer names wrap, and let a resized column lay out afresh.
      const shrunk = sizes.filter(([el, box]) => el.getBoundingClientRect().height < box.height);
      for (const [el, box] of shrunk) {
        el.style.minHeight = box.height + 'px';
        const watch = new ResizeObserver(() => {
          if (el.isConnected && el.getBoundingClientRect().width === box.width) return;
          watch.disconnect();
          el.style.removeProperty('min-height');
        });
        watch.observe(el);
      }
    });
  });
  arriving.push({ block, draw });
}

function idNode(doc, words, mark, topicId) {
  const find = lookup, answer = find(words);
  const draw = (result, previous) => {
    const a = anchor(doc, result.title, result);
    a.title = words; a.dataset.bareId = '';
    a.dataset.sourceLabel = result.title;
    a.dataset.words = String(words.length);
    return mark(a, previous);
  };
  if (answer?.route) return draw(answer);
  // An exact, already visible topic name can be plain text immediately.
  // Only id_links may grant the destination. Keep prefixes and misses literal.
  const listed = answer && topicId && listedName(topicId);
  const label = typeof listed === 'string' && listed;
  const held = mark(label ? doc.createElement('span') : doc.createTextNode(words));
  if (label) {
    held.textContent = label;
    held.dataset.words = String(words.length);
    held.dataset.sourceLabel = words;
  }
  answer?.then(result => {
    if (lookup !== find || result === undefined || (!result && !label)) return;
    // Copy can use a confirmed destination even while a selection holds
    // the original, noninteractive span in place.
    if (label && result) {
      held.dataset.sourceLabel = result.title;
      held.dataset.confirmedHref = routeHref(result.route);
    }
    const replace = () => {
      if (lookup !== find || !held.parentNode || (label ? held.textContent !== label : held.data !== words)) return;
      // Replacing a selection endpoint removes it from the native Range.
      const selection = doc.getSelection?.();
      if (selection && !selection.isCollapsed && selection.containsNode(held, true)) {
        doc.addEventListener('selectionchange', () => updateCardLabel(held, replace), { once: true });
        return;
      }
      const next = result ? draw(result, held) : mark(doc.createTextNode(words), held);
      held.parentNode.replaceChild(next, held);
    };
    if (label === result?.title) replace();
    else updateCardLabel(held, replace);
  });
  return held;
}

// What a link to a topic, or to a message or a Notebook page in one, shows given the topic's name.
const shown = (route, name) => route.message ? `Message in ${name}` : route.page ? `Notebook page in ${name}` : name;
// Whether a link shows its topic's name: a topic's id or address, or a
// message's, unless its author wrote its words.
const named = link => !link.written && link.route?.kind === 'topic' && !link.route.wiki;

function anchor(doc, words, link) {
  const a = doc.createElement('a');
  a.textContent = words; a.className = 'words-link';
  if (link.route) {
    a.href = routeHref(link.route);
    a.addEventListener('click', event => {
      event.stopPropagation();
      if (!opener || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); opener(link.route, a.textContent, a, link.writtenQuery === true);
    });
  } else {
    a.href = link.href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.addEventListener('click', event => event.stopPropagation());
  }
  return a;
}
// The link shows the topic's name. The Reader uses data-words to retain
// the authored link's length during selection.
function showName(a, words, link, name) {
  if (typeof name !== 'string' || !name) return false;
  a.textContent = shown(link.route, name); a.dataset.words = String(words.length);
  return true;
}
const shortName = route => route.message ? 'message' : route.page ? 'notebook page' : 'topic';
// A generated, single-line stack heading can share a card's pending name.
// It must never initiate a request of its own.
export function cardPreviewLabel(link, onNamed) {
  if (!named(link)) return null;
  const id = link.route.id;
  if (link.bare && peekId) {
    // An omission from id_links overrides a retained outline title. A
    // heading drawn first can join the body's lookup after this paint.
    const peek = peekId, answer = peek(id);
    if (answer === null) return null;
    if (answer?.route) return answer.title;
    if (onNamed) queueMicrotask(() => {
      const pending = peek(id);
      if (pending !== undefined) Promise.resolve(pending).then(result => {
        if (peekId === peek && result !== undefined) onNamed();
      });
    });
  }
  const name = listedName(id);
  if (typeof name === 'string' && name) return shown(link.route, name);
  if (link.bare) return null;
  if (name?.then && onNamed) name.then(title => { if (title) onNamed(); }, () => {});
  return shortName(link.route);
}
// Feed addresses stay links even when a name is unavailable. Keep the
// ordinary rendering on other surfaces, such as the Reader.
function topicLink(doc, words, link, place, card) {
  let name;
  try { name = namer(link.route.id); } catch { name = null; }
  const pending = name && typeof name.then === 'function';
  if (card && !link.bare && (pending || !name)) {
    const a = place(anchor(doc, shortName(link.route), link));
    a.dataset.words = String(words.length);
    a.title = words;
    a.dataset.sourceLabel = words;
    if (pending) name.then(title => {
      if (!title) return;
      a.dataset.sourceLabel = shown(link.route, title);
      const replace = () => {
        const selection = doc.getSelection?.();
        if (selection && !selection.isCollapsed && selection.containsNode(a, true)) {
          doc.addEventListener('selectionchange', () => updateCardLabel(a, replace), { once: true });
          return;
        }
        showName(a, words, link, title);
      };
      updateCardLabel(a, replace);
    }, () => {});
    return a;
  }
  if (!pending) {
    if (link.bare && !(typeof name === 'string' && name)) return place(doc.createTextNode(words));
    const a = place(anchor(doc, words, link));
    showName(a, words, link, name);
    if (card) {
      a.title = words;
      a.dataset.sourceLabel = a.textContent;
    }
    return a;
  }
  const a = place(anchor(doc, words, link)), held = link.bare ? place(doc.createTextNode(words)) : a;
  name.then(title => {
    if (!showName(a, words, link, title) || held === a || !held.parentNode) return;
    held.parentNode.replaceChild(a, held);
  }, () => {});
  return held;
}

// The link its author wrote as [words](target), as { href, route, written },
// or null when the target is neither a full http(s) address nor a query
// naming one of this instance’s existing places. Explicit angle destinations
// may also opt into a local { reference, written } that copies its path. An address
// goes to the target as written, whole: none of a bare address's endings
// apply, and a link to a topic keeps its words rather than showing the
// topic's name. Where such a link starts and ends is Markdown's to say
// (message-format.mjs).
export function writtenLink(target, { meter, localReference = false } = {}) {
  if (target.startsWith('?') || target.startsWith('/?')) {
    tick(meter, target.length);
    let url; try { url = new URL(target, globalThis.location.origin + '/'); } catch { return null; }
    const route = ownPlace(url);
    return route ? { href: url.href, route, written: true, writtenQuery: true } : null;
  }
  // Only an explicitly angle-wrapped destination may be a local reference.
  // It is display text with a title, never an address the browser can open.
  if (localReference && /^(?:\/|~|file:)/i.test(target)) {
    tick(meter, target.length);
    return { reference: target, written: true };
  }
  const url = /^https?:\/\//i.test(target) ? webAddress(target, meter) : null;
  return url ? { href: url.href, route: ownPlace(url), written: true } : null;
}

// One link as a node: an anchor showing words or a topic's name, or a local
// reference that copies the author's destination on click.
// mark(node): told of each node that stands for the words, an anchor that
// takes a bare id's place once its topic is named among them.
export function cardLinkNode(doc, words, link, mark) {
  return linkNode(doc, words, link, mark, true);
}
export function linkNode(doc, words, link, mark = node => node, card = false) {
  if (link.bare) {
    if (lookup) return idNode(doc, words, mark, card && link.route?.id);
    if (card || !link.route) return mark(doc.createTextNode(words));
  }
  if (link.reference !== undefined) {
    const reference = doc.createElement('span');
    reference.textContent = words; reference.className = 'words-link words-reference';
    // Preserve native text selection while keeping the surrounding card's
    // fold, edit and modifier-selection handlers out of this press.
    for (const type of ['pointerdown', 'mousedown', 'click']) reference.addEventListener(type, event => event.stopPropagation());
    copyLocalFileOnClick(reference, link.reference, doc);
    return mark(reference);
  }
  return named(link) ? topicLink(doc, words, link, mark, card) : mark(anchor(doc, words, link));
}

// A reply clips its first line. An opening also folds whitespace. Read the
// source before either change so a missing closer cannot turn code into a
// link. Each projected span must still cover its entire original spelling.
function excerptIds(source, text, partial, collapse) {
  const spans = proseIds(source, { partial });
  if (source === text) return spans;
  const projected = new Map(), leading = source.length - source.trimStart().length;
  let previous = leading, at = 0;
  for (const [start, end] of spans) {
    const gap = source.slice(previous, start);
    at += collapse ? gap.replace(/\s+/g, ' ').length : gap.length;
    if (at >= text.length) break;
    const right = at + end - start;
    if (text.slice(at, right) === source.slice(start, end)) projected.set(at, right);
    previous = end;
    at = right;
  }
  return projected;
}

// text as nodes: its words, with each link an anchor. place(node, start,
// end): told which characters of text each node stands for, an anchor that
// takes a bare id's place once its topic is named among them.
export function wordNodes(text, { doc = globalThis.document, partial = false, place = null, idOffsets = null, idSource = null, collapse = false } = {}) {
  text = String(text ?? '');
  const nodes = [];
  let at = 0;
  const source = idSource ?? text;
  const checkProse = proseIds && /`|~~~|\[/.test(source);
  const placed = (start, end) => node => { place?.(node, start, end); return node; };
  for (const link of webLinks(text, { partial })) {
    // Literal views keep the Markdown marks. Consult the message parser
    // only if both an ID and syntax that can hide one occur in this text.
    if (link.bare) {
      if (checkProse) idOffsets ??= excerptIds(source, text, partial, collapse);
      if (idOffsets && idOffsets.get(link.start) !== link.end) continue;
    }
    if (link.start > at) nodes.push(placed(at, link.start)(doc.createTextNode(text.slice(at, link.start))));
    nodes.push(linkNode(doc, text.slice(link.start, link.end), link, placed(link.start, link.end)));
    at = link.end;
  }
  if (at < text.length || !nodes.length) nodes.push(placed(at, text.length)(doc.createTextNode(text.slice(at))));
  return nodes;
}

// Puts text, with its links, in host in place of what host held.
export function linkWords(host, text, options = {}) {
  host.replaceChildren(...wordNodes(text, { doc: host.ownerDocument ?? globalThis.document, ...options }));
  return host;
}

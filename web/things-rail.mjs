import { swipeLanding } from './after-paint.mjs';
import { nameForId } from './actor-names.mjs';
import { displayRead } from './read-notices.mjs';
// The right rail of a topic or an outcome's Conversation (docs/rails.md).
// The Dock comes above Notebook on ordinary topic pages. Pull requests, Files,
// Waiting for…, Previews and
// Skills and tools show when present; Pipeline is last. A topic always lists
// its own pages and references. There is no scope switch, name row or Starred
// section. The Conversation is a topic too; the app resolves its old address
// before Shell.ready hands this rail its topic route.
//
// Everything comes from what Core already serves: pipeline, workspace_topics
// for Build topics, topic_messages, topic_images, memory_items, and topic_tools
// for the tools linked to this topic (docs/skills-and-tools.md).
// Previews and pull requests are the links people posted in messages; Core
// keeps no record of a pull request's state, so the rail says what it cannot
// know rather than guess.
//
// Like the outline it is the shell's (in-place-navigation.mjs): one element
// across moves, which reads through the page that is up. On a phone it is a
// sheet from the bottom, at middle widths a panel from the right, and beside
// the page when there is room; it reads only while it shows. What it shows
// is drawn for one topic: when it changes, what was shown goes at once, and a
// read for a topic left behind draws nothing.
import { DossierSelection, dossierRailRow } from './dossier-selection.mjs';
import { DossierSetMenu } from './dossier-set-menu.mjs';
import { afterId, paintChanged, paintMarks, questionOf, nextQuestionOf, landsOnUnread, landsOnWaiting, hasReaderWait, routeHref, topicTarget, TopicPages, hasUnread, findOutcomeUnread } from './topic-navigation.mjs';
import { bindImageTile } from './image-window-links.mjs';
import { paintThumb } from './image-pick.mjs';
import { clock, shownTime, datedTime } from './times.mjs';
import { unreached } from './api.mjs';
import { readFailure } from './freshness.mjs';
import { pipelineHref } from './pipeline.mjs';
import { refreshesContent, reloader } from './live.mjs';
import { listen } from './in-place-navigation.mjs';
import { KeyTree } from './key-tree.mjs';
import { noTagMatches, tagPanelRows } from './dossier-tag-panel.mjs';
import { paintRailTileTags, railTagRowSelector, railTagShortcut, railTileTagNames } from './dossier-tag-picker.mjs';
import { panes } from './panes.mjs';
import { ImageRailMenu } from './image-rail-menu.mjs';
import { WorkspaceLinks } from './workspace-links.mjs';
import { RailFiles } from './rail-files.mjs';
import { paintFileTile } from './file-tile.mjs';
import { wireFileOpen } from './attachment-open.mjs';
import { OutlineMenus } from './outline-menus.mjs';
import { keyAction, writing } from './pane-keys.mjs';
import { dismissMenuIn } from './message-menu.mjs';
import { revealSelection } from './reveal.mjs';
import { nearest } from './arrow-reach.mjs';
import { glyph, tagMark } from './glyphs.mjs';
import { lineText } from './lines.mjs';

// A Notebook page's first words: its body's lines without Markdown marks, joined, after its own title when it opens with
// it as a heading. The rail clamps them to three lines; this keeps no more than it could show.
export function openingWords(body, title) {
  const text = String(body ?? '').split(/\n+/).map(line => line.replace(/^#+\s*|[*_`>]/g, '').trim()).filter(Boolean).join(' ');
  const name = String(title ?? '').trim();
  const rest = name && text.toLowerCase().startsWith(name.toLowerCase()) ? text.slice(name.length).replace(/^[\s:.\u2014-]+/, '') : text;
  return rest.slice(0, 220);
}
import { book, orderOf, placeIn, scopeOf } from './outline-order.mjs';

export const SECTIONS = [
  ['notebook', 'Notebook'], ['prs', 'Pull requests'], ['images', 'Files'],
  ['waiting', 'Waiting for…'], ['previews', 'Links'], ['tools', 'Skills and tools'], ['pipeline', 'Pipeline'],
];
const DOCK_SECTION = ['dossiers', 'Dock'];
const KNOWLEDGE_SECTIONS = [['notebook', 'Pages'], ['images', 'FILES'], ['previews', 'Links']];

// Core scans up to 1,000 messages per window. Stop after four empty
// windows per search so opening Knowledge never walks a whole long topic.
const EMPTY_FILE_WINDOWS = 4;
function knowledgeFileCount(count, exact) {
  return { exact, count, label: exact ? String(count) : count ? `${count}+` : '' };
}

// A null cursor has reached the start. A null ID consumes the whole message.
function olderFileCursor(cursor, previous) {
  return previous !== null && (cursor === null || cursor[0] < previous[0] ||
    cursor[0] === previous[0] && previous[1] !== null &&
    (cursor[1] === null || afterId(previous[1], cursor[1])));
}

const validFileCursor = cursor => Array.isArray(cursor) && cursor.length === 2 &&
  Number.isSafeInteger(cursor[0]) && cursor[0] > 0;

function railImageLabel(resource) {
  return resource?.tags.length ? `Open image in a new tab, tags: ${railTileTagNames(resource.tags)}` : 'Open image in a new tab';
}

// How far back the rail looks for links in the current topic.
export const MESSAGES = 50;
// How many Notebook pages the section lists at first, and how many more each More pages brings.
export const NOTEBOOK_PAGE = 20;
// How many Build topics the Pipeline section lists at first, and how many more each More topics brings.
export const BUILD_PAGE = 20;

// The outcome's Build topics (item 297), each once, as the Pipeline section
// shows them: under Now one row for each topic a piece is being built in, its
// topic's row as the outline would draw it; then the Build topics Ready for
// review, until they are Done and fold into the outline's Done group; then any
// other. Each group is in the reader's own order where they placed its topics,
// as the outline keeps it (outline-order.mjs), and Core's otherwise.
// pieces: the pipeline's pieces in Now; builds: the Build topics Core lists,
// in its order; building: Core's open Build topics holding a piece under way,
// whatever page of builds they would fall on (null while the pipeline is off,
// when no topic is a Build topic and Now is the pipeline's own list). A piece
// whose topic is not among them is in a topic Done or archived, which is the
// outline's alone; saved: the reader's own order of the outcome's topics.
export function buildRows(pieces, builds, { titles = new Map(), building = null, saved = [] } = {}) {
  const rows = new Map([...(builds ?? []), ...(building ?? [])].map(item => [item.id, item]));
  const shown = new Set();
  const placed = list => { const byKey = new Map(list.map((row, at) => [row.topic ?? `\u0000${at}`, row])); return placeIn([...byKey.keys()], saved).map(key => byKey.get(key)); };
  const now = placed((pieces ?? []).filter(piece => {
    const topic = piece.topic?.id ?? null;
    if (topic === null) return true;
    if (shown.has(topic) || (building && !rows.has(topic))) return false;
    shown.add(topic);
    return true;
  }).map(piece => {
    const topic = piece.topic?.id ?? null;
    const item = rows.get(topic) ?? null;
    const title = item?.title_truncated ? item.title : piece.topic?.title;
    return { title: title || (piece.items ?? []).map(number => titles.get(number) ?? `Item ${number}`).join(', '),
      topic, stage: piece.stage?.name ?? null, since: piece.stage?.entered_ms ?? null, item };
  }));
  const rest = placed((builds ?? []).filter(item => !shown.has(item.id)).map(item => ({ title: item.title, topic: item.id, item })));
  return { now, review: rest.filter(row => row.item.state === 'review'), other: rest.filter(row => row.item.state !== 'review') };
}

// The central Outcomes count also covers Build, after the outline's lists.
export async function readBuildUnread(read, instanceId, workspaceId, current) {
  const now = await read('pipeline', { workspace_id: workspaceId, section: 'now', limit: 100 });
  const pages = new TopicPages(instanceId, workspaceId, null, 'build', true);
  let building = null;
  const select = () => {
    if (!pages.started) return { more: true };
    const { now: active, review, other } = buildRows(now.pieces, pages.items, { building, saved: pages.order?.ids });
    const firstActive = active.find(row => hasUnread(row.item));
    if (firstActive && building !== null) return { topic: firstActive.item };
    if (pages.next !== null) return { more: true };
    return { topic: (firstActive ?? review.find(row => hasUnread(row.item)) ?? other.find(row => hasUnread(row.item)))?.item };
  };
  const load = async () => {
    const cursor = pages.next;
    const answer = await read('workspace_topics', { workspace_id: workspaceId, build: true, limit: BUILD_PAGE, cursor: cursor ?? '' });
    if (!current()) return false;
    building = Array.isArray(answer.building) ? answer.building : null;
    return pages.accept(answer, cursor);
  };
  return findOutcomeUnread(select, load, current);
}

// Every web address in a message's words, with the words a Markdown link gave
// it, without the punctuation that ends a sentence after it.
const LINK = /\[([^\]\n]{1,200})\]\((?=<?https?:\/\/)|(https?:\/\/[^\s<>"'`]+)/gi;
const SHARED_LINK = /\[([^\]\n]{1,200})\]\((?=<?https?:\/\/|[^\s\u0085\u001c-\u001f)#]*\?)|(https?:\/\/[^\s\u0085\u001c-\u001f<>"'`]+|(?<![^\s\u0085\u001c-\u001f(<])[^\s\u0085\u001c-\u001f<>"'`()?#]*\?[^\s\u0085\u001c-\u001f<>"'`]+)/giu;

// Like the Feed, keep balanced parentheses and escaped punctuation inside
// a written destination. Only bare addresses lose sentence punctuation.
function writtenEnd(body, start) {
  let depth = 1;
  for (let i = start; i < body.length; i++) {
    const c = body[i];
    if (/[\s\u0085\u001c-\u001f]/u.test(c)) break;
    if (c === '\\' && /[!-/:-@[-`{-~]/.test(body[i + 1])) i++;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

const unescapeTarget = target => target.replace(/\\([!-/:-@[-`{-~])/g, '$1');

function* rawLinksIn(body, pattern) {
  const words = String(body ?? ''), scan = new RegExp(pattern);
  let match;
  while ((match = scan.exec(words))) {
    if (match[1] !== undefined) {
      const start = scan.lastIndex;
      if (words[start] === '<') {
        // Consume a whole Feed destination, including spaces and escaped brackets.
        // If the close is malformed, skip the address run instead of indexing a prefix.
        const angle = /<(?:((?:[^\\<>\r\n]|\\[^\r\n])+)>\)|[^\s\u0085\u001c-\u001f<>]*)/uy;
        angle.lastIndex = start;
        const target = angle.exec(words);
        scan.lastIndex = angle.lastIndex;
        // Only ASCII spaces are allowed. URL strips trailing spaces before serialization.
        if (target[1] && !/[^\S ]|\p{Cc}/u.test(target[1])) {
          yield { url: unescapeTarget(target[1]).trimEnd().replaceAll(' ', '%20'), text: match[1] };
        }
        continue;
      }
      const end = writtenEnd(words, start);
      if (end >= 0) {
        yield { url: unescapeTarget(words.slice(start, end)), text: match[1] };
        scan.lastIndex = end + 1;
      }
      continue;
    }
    let url = match[2].replace(/[.,;:!?…]+$/, '');
    const excess = (url.match(/\)/g)?.length ?? 0) - (url.match(/\(/g)?.length ?? 0);
    const trim = Math.min(excess, url.match(/\)+$/)?.[0].length ?? 0);
    if (trim > 0) url = url.slice(0, -trim);
    yield { url, text: null };
  }
}
export function linksIn(body) {
  const found = [];
  for (const { url, text } of rawLinksIn(body, LINK)) {
    try { found.push({ url: new URL(url).href, text }); } catch { /* not an address */ }
  }
  return found;
}
// A pull request's address: its repository and number.
export function pullRequest(url) {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#]|$)/.exec(url);
  return match ? { repo: match[2], number: Number(match[3]), href: `https://github.com/${match[1]}/${match[2]}/pull/${match[3]}` } : null;
}
// A preview: a build served on this team's private network (a tailnet name,
// or this machine), or a page whose address says it is a preview or a mockup.
export function isPreview(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (pullRequest(url) || parsed.hostname === 'github.com') return false;
  return parsed.hostname.endsWith('.ts.net') || ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || /\/(previews?|mockups?)(\/|$)/i.test(parsed.pathname);
}
// The shared-link kinds Core indexes, kept in agreement by the cross-runtime fixture.
export function sharedMessageLinks(body) {
  const entries = new Map();
  const size = new TextEncoder();
  for (const { url: raw, text } of rawLinksIn(body, SHARED_LINK)) {
    if (!raw || size.encode(raw).length > 4096 || /[\s\p{Cc}\\\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(raw)) continue;
    const absolute = /^(?:https?:)?\/\//i.test(raw);
    if (!absolute && /^[a-z][a-z\d+.-]*:/i.test(raw)) continue;
    const authority = absolute ? /^(?:https?:)?\/+([^/?#]+)/i.exec(raw)?.[1] : null;
    let parsed, decodedAuthority;
    try {
      parsed = absolute ? new URL(raw.startsWith('//') ? 'https:' + raw : raw) : new URL(raw, 'https://relative.invalid/');
      decodedAuthority = authority ? decodeURIComponent(authority) : '';
      // The URL parser may retain invalid ASCII A-labels for navigation.
      // A Unicode suffix makes its IDNA validation reject those labels.
      if (absolute && /(^|\.)xn--/.test(parsed.hostname)) {
        new URL(`https://${parsed.hostname.replace(/\.$/, '')}.é/`);
      }
    } catch { continue; }
    if (absolute && parsed.pathname.includes('^')) {
      parsed.pathname = parsed.pathname.replaceAll('^', '%5E');
    }
    if (parsed.username || parsed.password || authority?.includes('@') || absolute && size.encode(parsed.href).length > 4096) continue;
    const topic = parsed.searchParams.get('topic'), page = parsed.searchParams.get('page');
    const pr = absolute ? pullRequest(parsed.href) : null;
    let url = absolute ? parsed.href : raw;
    if (/[\u200c\u200d]/.test(decodedAuthority)) continue;
    if (/[^\x00-\x7f]/.test(decodedAuthority)) {
      url = parsed.protocol + '//' + authority + parsed.href.slice(parsed.origin.length);
    }
    let kind;
    if (/^t-[0-9a-f]{32}$/.test(topic ?? '')) {
      if (/^n-[0-9a-f]{32}$/.test(page ?? '')) kind = 'PAGE';
    } else if (pr) {
      kind = 'PR'; url = pr.href;
    } else if (absolute && parsed.hostname === 'claude.ai' && /^\/(?:code\/)?artifact\/[^/]/.test(parsed.pathname)) {
      kind = 'ARTIFACT';
    } else if (absolute && isPreview(url)) kind = 'PREVIEW';
    else if (/^https?:\/\//i.test(raw)) kind = 'WEB';
    if (!kind) continue;
    const title = text?.replace(/^[\s\u0085\u001c-\u001f]+|[\s\u0085\u001c-\u001f]+$/g, '') || null;
    if (!entries.has(url)) entries.set(url, { url, title, kind, position: entries.size });
    else if (title && entries.get(url).title === null) entries.get(url).title = title;
  }
  return [...entries.values()];
}
const shortAddress = url => { try { const u = new URL(url); return (u.host + u.pathname).replace(/\/$/, ''); } catch { return url; } };
function setWords(node, words) {
  if (node.textContent !== words) node.textContent = words;
}

// The previews and pull requests in messages, newest first, each once: the
// newest message that carries it names where it came from.
export function thingsIn(messages) {
  const previews = new Map(), prs = new Map();
  for (const message of [...messages].sort((a, b) => (b.sent_ms ?? 0) - (a.sent_ms ?? 0))) {
    for (const { url, text } of linksIn(message.body)) {
      const pr = pullRequest(url);
      if (pr) {
        const key = pr.href;
        if (!prs.has(key)) prs.set(key, { ...pr, title: text ?? `${pr.repo} #${pr.number}`, message });
        else if (text && prs.get(key).title === `${pr.repo} #${pr.number}`) prs.get(key).title = text;
      } else if (isPreview(url) && !previews.has(url)) previews.set(url, { url, title: text ?? shortAddress(url), message });
    }
  }
  return { previews: [...previews.values()], prs: [...prs.values()] };
}
// What the reader asked for and where it stands: the pipeline items they
// raised in this topic that are in Now or Next, at their stage.
export function waitingFor({ reader, now = [], next = [], topic }) {
  const rows = [];
  for (const item of [...now, ...next]) {
    if (item.raised_by !== reader || item.shipped) continue;
    if (item.pieceTopic !== topic) continue;
    rows.push({ what: item.title, where: item.stage?.name ? { stage: item.stage.name, since: item.stage.entered_ms } : { words: item.section === 'now' ? 'In Now' : 'Next' }, item });
  }
  return rows;
}

// Which sections this person keeps open, on this browser; each is open until
// they fold it.
export class SectionFolds {
  constructor(storage, key) { Object.assign(this, { storage, key }); }
  read() { try { const value = JSON.parse(this.storage?.getItem(this.key) ?? '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; } }
  isOpen(name) { return this.read()[name] !== false; }
  set(name, open) { try { this.storage?.setItem(this.key, JSON.stringify({ ...this.read(), [name]: open })); } catch { /* kept for this page only */ } }
}

const element = (doc, tag, props = {}, ...children) => {
  const node = Object.assign(doc.createElement(tag), props);
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return node;
};
const plainClick = event => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
const settle = promise => promise.then(value => ({ value }), error => ({ error }));

export class ThingsRail {
  constructor({ host, backdrop, storage = null, doc = host.ownerDocument, win = doc.defaultView }) {
    Object.assign(this, { host, backdrop, storage, doc, win });
    this.handles = null; this.unlisten = null; this.stale = false; this.serial = 0; this.folds = null;
    // The Notebook section's current-topic pencil; how many of its
    // pages the person has asked to see; and the first page More brought, which takes the focus from More.
    this.creators = new Map(); this.notebookWant = NOTEBOOK_PAGE; this.notebookFrom = null;
    this.filesWant = 24; this.filesFrom = null;
    // How many of the outcome's Build topics the person has asked to see, and the rows shown when More topics was pressed.
    this.buildWant = BUILD_PAGE; this.buildFrom = null;
    // Each place's messages and images, with the version of the topic they were read at (readPlace).
    this.kept = new Map();
    let trigger = 'initial';
    const reload = reloader(() => {
      const current = trigger;
      const order = this.handles?.railReadOrder;
      return order ? order.whileVisible(() => this.load(current)) : this.load(current);
    });
    this.reload = (openingTrigger = 'initial') => { trigger = openingTrigger; return reload(); };
    this.build();
    this.imageMenus = new ImageRailMenu(this);
    this.links = new WorkspaceLinks(this);
    this.files = new RailFiles(this);
    const rail = this;
    this.notebookMenus = new OutlineMenus({ doc, list: this.sections.get('notebook').body,
      message: this.message, get handles() { return rail.handles; } });
    // The keys move through the sections and their rows as one tree
    // (key-tree.mjs): ↑ ↓ between them, → and ⌘→ ⌘← open and fold a
    // section, Return opens a row, and plain ← goes back to the messages
    // without folding. The generic arrow owner reaches only controls
    // actually present; this rail has no scope controls or name row.
    // Thumbnail grids answer their plain arrows before the tree's linear step (1007).
    // The shelf is a sibling of the sections: the whole rail is one cursor
    // owner, including replicas that its own scroller currently hides.
    this.dossierSelection = new DossierSelection(this.host, () => this.knowledgeSelectionTree ?? this.tree, {
      changed: () => this.dossierSetMenu.dismiss(),
      offeredLimit: () => this.handles?.bootstrap?.limits?.dossier_batch_targets,
      phone: () => (this.knowledgeResources || this.isOpen()) && this.win.matchMedia?.('(max-width: 760px)').matches,
      paintPhone: words => {
        if (this.selectionBar.hidden !== !words) this.selectionBar.hidden = !words;
        if (this.selectionCount.textContent !== words) this.selectionCount.textContent = words;
      },
    });
    this.dossierSetMenu = new DossierSetMenu({
      host: this.host, selection: this.dossierSelection, handles: () => this.handles, linksMayWrite: () => this.links.mayWrite,
    });
    this.listenForSelection(this.host);
    this.host.addEventListener('pointermove', event => {
      this.dossierSelection.sweep(event, this.handles?.openDossiers?.pointerMovement === event);
    }, true);
    listen(doc, 'keyup', event => { if (event.key === 'Shift' && !event.shiftKey) this.dossierSelection.endSweep(); }, true);
    listen(win, 'blur', () => this.dossierSelection.endSweep());
    this.host.addEventListener('keydown', event => {
      if (this.tagShortcut(event)) return;
      if (!this.dossierShortcut(event) && !this.dossierSelection.key(event)) this.gridKey(event);
    }, true);
    this.tree = new KeyTree({ root: this.host, doc, label: 'The topic\'s things', column: this.host, rows: () => this.treeRows(false),
      syncRows: rows => { if (!this.knowledgeResources) this.dossierSelection.sync(rows); },
      fallback: (...args) => this.missingRow(...args), act: (action, row, rows) => this.act(action, row, rows) });
    // The sheet closes with Escape, its ✕ and a tap beside it; the shell keeps these across moves.
    listen(doc, 'keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key !== 'Escape') return;
      const canFilter = Boolean(this.handles?.pickedTag);
      if (canFilter && !this.host.contains(event.target) && writing(event.target)) return;
      const pending = this.dossierExtension;
      this.dossierExtension = null;
      if (this.dossierSetMenu.dismiss(true) || (canFilter && dismissMenuIn(this.host)) || this.dossierSelection.clear()) {
        event.preventDefault();
      } else if (this.shows() && this.handles?.pickedTag?.()) {
        event.preventDefault();
        this.clearPickedTag();
      } else if (this.isOpen()) {
        event.preventDefault(); this.close(true);
      } else if (pending) event.preventDefault();
    });
    listen(backdrop, 'click', () => this.close(true));
    this.wide = win.matchMedia?.('(min-width: 1181px)') ?? null;
    if (this.wide) listen(this.wide, 'change', () => {
      if (this.wide.matches) this.close(false);
      this.handles?.openDossiers?.shown();
      if (this.stale && this.shows()) this.reload();
    });
  }
  listenForSelection(host, signal) {
    host.addEventListener('dossier-set-menu', event => {
      if (!this.dossierSelection.section) return;
      event.preventDefault();
      this.dossierSetMenu.open(event.target, event.detail.at);
    }, { signal });
    host.addEventListener('mousedown', event => this.dossierSelection.pointer(event), { capture: true, signal });
    host.addEventListener('click', event => {
      if (!this.handles?.openDossiers?.isLinkClick?.(event)) this.dossierSelection.click(event);
    }, { capture: true, signal });
  }
  build() {
    const doc = this.doc;
    this.heading = element(doc, 'h2', { id: 'things-heading', textContent: 'In this topic' });
    this.closer = element(doc, 'button', { type: 'button', className: 'quiet things-close', id: 'things-close', textContent: '✕' });
    this.closer.setAttribute('aria-label', 'Close');
    this.closer.onclick = () => this.close(true);
    this.selectionCount = element(doc, 'span', { className: 'things-selection-count' });
    const done = element(doc, 'button', { type: 'button', textContent: 'Done', className: 'quiet things-selection-done' });
    done.onclick = () => {
      const selected = this.knowledgeResources && this.dossierSelection.rowFor([...this.dossierSelection.ids][0]);
      this.dossierSelection.clear();
      (selected || this.closer).focus({ preventScroll: true });
    };
    this.selectionBar = element(doc, 'div', { className: 'things-selection-bar', hidden: true }, this.selectionCount, done);
    this.tagName = element(doc, 'span', { className: 'rail-tag-name' });
    this.tagCount = element(doc, 'span', { className: 'rail-tag-count' });
    this.tagClear = element(doc, 'button', { type: 'button', className: 'quiet rail-tag-clear', textContent: '✕' });
    this.tagClear.setAttribute('aria-label', 'Clear tag');
    this.tagClear.onclick = () => this.clearPickedTag();
    const tagLabel = element(doc, 'span', { className: 'rail-tag-status' },
      tagMark(doc, { 'aria-hidden': 'true' }), this.tagName, this.tagCount);
    tagLabel.setAttribute('aria-hidden', 'true');
    this.tagStatus = element(doc, 'span', { className: 'sr-only' });
    this.tagStatus.setAttribute('role', 'status');
    this.tagStatus.setAttribute('aria-atomic', 'true');
    this.tagBar = element(doc, 'div', { className: 'rail-tag-bar', hidden: true }, tagLabel, this.tagClear);
    const controls = element(doc, 'div', { className: 'rail-top-controls' }, this.tagStatus, this.tagBar, this.selectionBar);
    controls.dataset.selectionOccluder = 'top';
    this.sections = new Map();
    const holder = this.holder = element(doc, 'div', { className: 'things-sections' });
    for (const [key, label] of [DOCK_SECTION, ...SECTIONS]) {
      const sum = element(doc, 'span', { className: 'sum' }), body = element(doc, 'div', { className: 'things-body' });
      const disclosure = element(doc, 'button', { type: 'button', className: 'things-disclosure ol-disclosure', tabIndex: 0 }, glyph('chevron', doc));
      const name = element(doc, 'span', { className: 'things-section-name', textContent: label });
      if (key === 'dossiers') {
        name.classList.add('dock-heading');
        name.prepend(glyph('dossier', doc, 13));
      }
      const summary = element(doc, 'summary', {}, disclosure, name);
      if (key === 'images') name.append(' ', sum);
      else summary.append(sum);
      const details = element(doc, 'details', { className: 'things-sec', hidden: true }, summary, body);
      details.dataset.key = key;
      body.id = 'things-' + key + '-body';
      disclosure.setAttribute('aria-controls', body.id);
      const paintDisclosure = () => {
        disclosure.setAttribute('aria-expanded', String(Boolean(details.open)));
        disclosure.setAttribute('aria-label', `${details.open ? 'Fold' : 'Open'} ${label}`);
      };
      const part = { details, summary, disclosure, sum, body, drawn: null, paintDisclosure };
      part.name = name;
      part.label = label;
      summary.addEventListener('click', event => {
        if (this.knowledgeResources?.contains(details) && !event.target.closest?.('button, input')) event.preventDefault();
      });
      disclosure.onclick = event => {
        if (!plainClick(event)) return;
        event.preventDefault(); event.stopPropagation();
        details.open = !details.open; paintDisclosure();
      };
      disclosure.onkeydown = event => this.sectionKey(event, part);
      summary.onkeydown = event => {
        if (!this.knowledgeResources?.contains(details) && keyAction(event) === 'left') this.sectionKey(event, part);
      };
      paintDisclosure();
      // What the person folds or opens is kept; the rail sets a fold only as its section appears (paint).
      details.addEventListener('toggle', () => {
        paintDisclosure();
        if (this.folds && !this.knowledgeResources?.contains(details) && !this.handles?.pickedTag?.()) this.folds.set(key, details.open);
        if (key === 'dossiers') this.handles?.openDossiers?.shown();
      });
      holder.append(details);
      this.sections.set(key, part);
    }
    this.nothing = element(doc, 'p', { className: 'things-empty', hidden: true });
    this.message = element(doc, 'p', { className: 'notice things-read-status', hidden: true }); this.message.setAttribute('role', 'status');
    this.retry = element(doc, 'button', { type: 'button', className: 'things-read-retry', textContent: 'Try again', hidden: true });
    this.retry.onclick = () => { this.handles?.sharedLinks?.retry(); this.reload(); };
    this.host.replaceChildren(element(doc, 'div', { className: 'things-head' }, this.heading, this.closer),
      controls, holder, this.nothing, this.message, this.retry);
    this.host.hidden = true;
  }
  // A disclosure is its own stop, like the outline's. Its ↑/↓ continue at
  // the heading's place in the tree; → retains the Notebook pencil's stop.
  sectionKey(event, part) {
    const action = keyAction(event), { details, summary, disclosure } = part;
    const consume = () => { event.preventDefault(); event.stopPropagation(); };
    if (action === 'left') { consume(); panes.step('things', 'left', this.doc); return; }
    if (event.target !== disclosure) return;
    if (!event.defaultPrevented && !event.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && ['Enter', ' '].includes(event.key)) {
      consume();
      if (!event.repeat) { details.open = !details.open; part.paintDisclosure(); }
      return;
    }
    const rows = this.tree.list(), at = rows.findIndex(row => row.el === summary);
    if (action === 'up' || action === 'down') {
      const next = rows[at + (action === 'up' ? -1 : 1)];
      if (next) { consume(); this.tree.go(next); }
    } else if (action === 'right') {
      const control = [...summary.querySelectorAll('button:not([disabled]), a[href]')]
        .find(el => el !== disclosure && el.isConnected && (typeof el.checkVisibility === 'function' ? el.checkVisibility() : el.getClientRects().length));
      if (control) { consume(); control.focus({ preventScroll: true }); revealSelection(control); }
    }
  }
  tagShortcut(event) {
    if (!railTagShortcut(event) || writing(event.target) || writing(this.doc.activeElement)) return false;
    const dossier = dossierRailRow(event.target);
    const opened = dossier
      ? this.handles?.tagRailDossier?.(dossier.dataset.openDossier ?? dossier.dataset.id, dossier)
      : this.handles?.tagRailResource?.(event.target.closest?.(railTagRowSelector), event.target);
    if (!opened) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  dossierShortcut(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !event.metaKey ||
        event.altKey || event.ctrlKey || writing(event.target) || writing(this.doc.activeElement))
      return false;
    const targets = this.dossierSelection.dossierTargets(event);
    if (!targets) return false;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown')
      return targets.section === 'open' && this.handles?.openDossiers?.moveShortcut(event, targets.row,
        this.dossierSelection.has(targets.row));
    if (event.shiftKey) return false;
    const action = { ArrowRight: 'aside', Backspace: 'trash' }[event.key];
    if (!action) return false;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return true;
    if (action === 'aside') {
      if (targets.section === 'open') {
        const roster = this.handles?.openDossiers;
        if (roster) Promise.resolve(roster.dockShortcut(targets.row, targets.ids)).catch(roster.failed);
      }
    } else this.dossierSetMenu.shortcut(targets.row, targets.ids, action);
    return true;
  }

  extendDossierFromFeed(root) {
    const handles = this.handles, roster = handles?.openDossiers, selection = this.dossierSelection;
    const anchor = selection.pressed;
    if (!roster || this.host.hidden || this.host.closest('[inert]') ||
        !this.treeRows().some(row => row.key === anchor && row.el.dataset.openDossier === root)) return false;

    const origin = this.doc.activeElement, opening = !this.shows();
    this.dossierExtension = null;
    if (opening) this.open();
    const extend = ready => {
      const selected = ready && selection.extendFromFeed(root, this.tree.list());
      if (!selected && opening) {
        this.close(false);
        origin.focus({ preventScroll: true });
        if (this.doc.activeElement !== origin) this.control()?.focus({ preventScroll: true });
      }
    };
    if (!roster.dirty && !roster.busy) {
      extend(!roster.error);
      return true;
    }

    // A closed drawer can have an older order. Use the refreshed rows only
    // while this is still the same selection gesture on the same topic.
    const focus = this.doc.activeElement, version = selection.version;
    const gesture = this.dossierExtension = {};
    roster.currentRows().then(ready => {
      if (this.dossierExtension !== gesture) return;
      this.dossierExtension = null;
      if (this.handles === handles && this.shows() && this.doc.activeElement === focus &&
          selection.version === version && selection.pressed === anchor) extend(ready);
    });
    return true;
  }

  // Real positions define the row and column, including after a resize. Only
  // this grid owns its arrows; menus, writing and the rest of the tree keep theirs.
  gridKey(event) {
    const action = keyAction(event);
    if (!['left', 'right', 'up', 'down'].includes(action)) return;
    const target = event.target.closest?.('a[href], button'), grid = target?.closest('.things-thumbs, .archive-shelf-row');
    if (!grid || !this.host.contains(grid) || Object.hasOwn(target?.dataset ?? {}, 'linkMenu')) return;
    const rows = this.tree.list(), byElement = new Map(rows.map(row => [row.el, row]));
    const cells = [...grid.querySelectorAll('a[href], button')].filter(el => byElement.has(el) && !el.disabled && !el.closest('[inert], [aria-hidden=true]'))
      .map(el => ({ el, box: el.getBoundingClientRect() })).filter(({ box }) => box.width > 0 && box.height > 0);
    const from = cells.find(cell => cell.el === target);
    if (!from) return;
    const returning = this.imageReturn; this.imageReturn = null;
    const consume = () => { event.preventDefault(); event.stopPropagation(); };
    const go = el => {
      const row = byElement.get(el); if (!row) return;
      const before = this.doc.activeElement;
      this.tree.go(row);
      // The picture keeps its existing Return/new-tab action, including after menu Escape.
      const image = el?.querySelector('img.image-thumb:not([hidden])');
      if (image?.isConnected) { image.focus({ preventScroll: true }); revealSelection(image); }
      if (this.doc.activeElement !== before) consume();
    };
    const overlap = (a, b, lo, hi) => Math.min(a[hi], b[hi]) - Math.max(a[lo], b[lo]) > .5;
    const horizontal = action === 'left' || action === 'right';
    let candidates;
    if (horizontal) candidates = cells.filter(cell => cell !== from && overlap(cell.box, from.box, 'top', 'bottom'));
    else {
      const down = action === 'down', gap = box => down ? box.top - from.box.bottom : from.box.top - box.bottom;
      const beyond = cells.filter(cell => cell !== from && gap(cell.box) >= -.5);
      const adjacent = beyond.reduce((best, cell) => !best || gap(cell.box) < gap(best.box) ? cell : best, null);
      if (!adjacent) {
        // The whole-grid boundary owns the key even when no exit exists.
        // Otherwise KeyTree would step sideways from the pressed cell.
        consume();
        const first = Math.min(...cells.map(cell => rows.indexOf(byElement.get(cell.el))));
        const last = Math.max(...cells.map(cell => rows.indexOf(byElement.get(cell.el))));
        if (!down && grid.classList.contains('archive-shelf-row')) {
          // Geometry crosses to Images only when it is the immediately
          // preceding section; intervening rows keep their tree order.
          if (!rows[first - 1]?.el.closest('.things-thumbs')) {
            go(rows[first - 1]?.el);
            return;
          }
          const images = rows.filter(row => row.el.closest('.things-thumbs')).map(row => ({ el: row.el, box: row.el.getBoundingClientRect() }))
            .filter(cell => cell.box.width > 0 && cell.box.height > 0);
          const bottom = Math.max(...images.map(cell => cell.box.top));
          const lastImages = images.filter(cell => Math.abs(cell.box.top - bottom) < 1);
          const remembered = returning?.archive === byElement.get(target)?.key &&
            lastImages.find(cell => byElement.get(cell.el)?.key === returning.image);
          const aligned = lastImages.filter(cell => overlap(cell.box, from.box, 'left', 'right'));
          const middle = box => (box.left + box.right) / 2;
          const next = remembered || (aligned.length ? aligned : lastImages).sort((a, b) => Math.abs(middle(a.box) - middle(from.box)) - Math.abs(middle(b.box) - middle(from.box)))[0];
          if (next) go(next.el);
        } else if (!down) go(byElement.get(target)?.parent);
        else {
          const next = rows[last + 1];
          if (next && grid.classList.contains('things-thumbs') && next.el.classList.contains('shelf-dossier'))
            this.imageReturn = { archive: next.key, image: byElement.get(target).key };
          go(next?.el);
        }
        return;
      }
      candidates = beyond.filter(cell => overlap(cell.box, adjacent.box, 'top', 'bottom') && overlap(cell.box, from.box, 'left', 'right'));
    }
    const next = nearest(from.box, candidates, action);
    if (next) go(next);
    // 1007's explicit partial Images row exception (Warp16397): an
    // unmatched column stays put; actual grid exits still reach the tree.
    else if (!horizontal && grid.classList.contains('things-thumbs')) consume();
    else if (action === 'left' && panes.step('things', 'left', this.doc)) consume();
  }
  // Keep the cursor among dossier neighbors when an individual row disappears.
  missingRow(key, previous, rows) {
    const openPrefix = 'section:dossiers|dossier:';
    const open = key?.startsWith(openPrefix);
    const prefix = open ? openPrefix : 'archive:';
    if (!key?.startsWith(prefix)) return null;
    const at = previous.findIndex(row => row.key === key);
    if (at < 0) return null;
    const present = new Map(rows.map(row => [row.key, row]));
    const heading = open ? present.get('section:dossiers') : null;
    if (open && !heading?.expanded) return null;
    // A whole shelf hidden by layout keeps its place for when it returns.
    if (!open && !previous.some(row => row.key.startsWith(prefix) && present.has(row.key))) return null;
    return [...previous.slice(at + 1), ...previous.slice(0, at).reverse()]
      .filter(row => !open || row.key.startsWith(prefix)).map(row => present.get(row.key)).find(Boolean) ?? heading ?? null;
  }
  // Each section shown, and under an open one what can be pressed in it.
  sectionRows(holder) {
    const rows = [];
    for (const [key, part] of this.sections) {
      if (part.details.hidden || !holder.contains(part.details)) continue;
      const summary = part.details.querySelector(':scope > summary');
      rows.push({ el: summary, level: 1, set: holder, key: 'section:' + key, parent: null, expanded: part.details.open });
      if (!part.details.open) continue;
      for (const el of part.body.querySelectorAll('a[href], button')) {
        if (Object.hasOwn(el.dataset, 'linkMenu')) continue;
        // Several images can share their message's link; the attachment
        // identity keeps each picture its own cursor place across refresh.
        const identity = el.dataset.openDossier ? 'dossier:' + el.dataset.openDossier :
          el.dataset.openDossierUnread ? 'dossier-unread:' + el.dataset.openDossierUnread :
          el.dataset.railImage ? 'image:' + el.dataset.railImage :
          el.dataset.railFile ? 'file:' + el.dataset.railFile : el.getAttribute('href') ?? el.textContent.trim();
        rows.push({ el, level: 2, set: part.details, key: `section:${key}|${identity}`, parent: summary });
      }
    }
    return rows;
  }
  treeRows(syncSelection = true) {
    const rows = this.sectionRows(this.holder);
    const tags = this.host.querySelector('.tag-shelf');
    if (this.drawnOnce && tags && !tags.hidden) {
      tagPanelRows(tags.querySelector('.tag-switches'), rows);
    }
    const shelf = this.host.querySelector('.archive-shelf');
    if (this.drawnOnce && shelf && !shelf.hidden) {
      for (const el of shelf.querySelectorAll('.shelf-dossier')) {
        rows.push({ el, level: 1, set: shelf, key: 'archive:' + el.dataset.id, parent: null });
      }
      const archiveMore = shelf.querySelector(':scope > .archive-shelf-more:not([hidden])');
      if (archiveMore) rows.push({ el: archiveMore, level: 1, set: shelf, key: 'archive:more', parent: null });
      const trash = shelf.querySelector(':scope > .archive-trash');
      if (trash) {
        const summary = trash.querySelector(':scope > summary');
        rows.push({ el: summary, level: 1, set: shelf, key: 'trash', parent: null, expanded: trash.open });
        if (trash.open) {
          for (const el of trash.querySelectorAll('.archive-trash-action:not(:disabled)')) {
            rows.push({ el, level: 2, set: trash, key: 'trash:' + el.parentElement.dataset.id, parent: summary });
          }
          const more = trash.querySelector(':scope > .archive-shelf-more:not([hidden], :disabled)');
          if (more) rows.push({ el: more, level: 2, set: trash, key: 'trash:more', parent: summary });
        }
      }
    }
    if (syncSelection && !this.knowledgeResources) this.dossierSelection?.sync(rows);
    return rows;
  }
  act(action, row, rows) {
    if (action === 'undo') {
      const selected = this.dossierSelection?.has(row.el);
      if (row.el.dataset?.pageId !== undefined || row.el.closest?.('[data-key=notebook]'))
        return selected ? this.handles?.undoNotebookBatch?.() ?? false : false;
      if (selected && this.dossierSelection.section === 'images') return this.handles?.undoFileBatch?.() ?? false;
      if (selected && this.dossierSelection.section === 'previews') return this.handles?.undoLinkBatch?.() ?? false;
      return this.handles?.undoRailDossier?.((words, title) => this.dossierSetMenu.message(words, null, title ?? '')) ?? false;
    }
    const section = row.level === 1 ? row.el.parentElement : row.el.closest('details');
    if (action === 'left' && row.key?.startsWith('tag:') &&
        this.tree.stepOut(row, rows, each => { each.el.parentElement.open = false; })) return;
    // A plain Left always crosses the pane; folding is an explicit action.
    if (action === 'left') { panes.step('things', 'left', this.doc); return; }
    if (action === 'right') { this.tree.stepIn(row, rows, each => { each.el.parentElement.open = true; }); return; }
    // ⌘Return: a new message in the page's place, the panel over the page put away first.
    if (action === 'write') { this.leave(); panes.write?.(null); return; }
    if (section?.matches('details') && row.el.matches('summary')) {
      if (action === 'open') section.open = true;
      if (action === 'fold') section.open = false;
    }
  }
  // The keys come to the rail, on the row they were last on.
  focus() { return this.tree.focus(); }
  isOpen() { return this.doc.documentElement.hasAttribute('data-things-open'); }
  // Whether the rail is on screen: beside the page, or open as a sheet or panel.
  knowledgeReplacesRail() {
    return this.doc.body?.hasAttribute('data-topic-knowledge');
  }
  shows() { return !this.host.hidden && !this.knowledgeReplacesRail() && (this.wide?.matches || this.isOpen()); }
  open() {
    if (this.host.hidden || this.knowledgeReplacesRail()) return;
    this.doc.documentElement.setAttribute('data-things-open', '');
    this.backdrop.hidden = false;
    this.cover(!this.wide?.matches);
    this.control()?.setAttribute('aria-expanded', 'true');
    this.closer.focus();
    this.handles?.openDossiers?.shown();
    if (this.stale || !this.drawnOnce) this.reload();
  }
  close(focus) {
    this.dossierExtension = null;
    this.dossierSelection?.clear();
    if (!this.isOpen()) return;
    this.doc.documentElement.removeAttribute('data-things-open');
    this.backdrop.hidden = true;
    this.cover(false);
    const control = this.control();
    control?.setAttribute('aria-expanded', 'false');
    if (focus) control?.focus();
  }
  // Open over the dimmed page, the rail is all that can be reached: the page
  // and the outline under it take no keys, focus or presses, as under the
  // outline's drawer (rail-drawer.mjs), so a key never acts on what it covers.
  cover(on) { for (const id of ['main', 'rail']) { const part = this.doc.getElementById(id); if (part) part.inert = on; } }
  // The keys leave the rail (panes.mjs): open over the page, it closes first.
  leave() { this.close(false); }
  control() { return this.doc.getElementById('things-open'); }
  knowledgeResourceExpansion() {
    if (!this.knowledgeResources) return [];
    return KNOWLEDGE_SECTIONS.map(([key]) => key)
      .filter(key => this.sections.get(key).details.hasAttribute('data-resource-expanded'));
  }
  mountKnowledgeResources(host, status, expanded = []) {
    // A late Links update can repaint the last rail snapshot. The shelves
    // need their own read before they can show a whole Notebook count.
    this.retireReads();
    this.lastFound = null;
    // Knowledge ignores the Feed tag. A failed read must not reuse Links
    // from the other scope in either direction.
    if (this.handles?.pickedTag?.()) this.links.resetScope();
    this.knowledgeResources = host;
    this.knowledgeResourceKeys = new AbortController();
    const signal = this.knowledgeResourceKeys.signal;
    this.dossierSelection.moveTo(host);
    const announcement = element(this.doc, 'span', { className: 'sr-only' });
    announcement.setAttribute('role', 'status');
    this.knowledgeSelectionTree = {
      list: () => this.sectionRows(host).filter(({ el }) => el.getClientRects().length),
      go: ({ el }) => { el.focus({ preventScroll: true }); revealSelection(el); },
      say: words => setWords(announcement, words),
    };
    this.selectionBarOrigin = this.selectionBar.parentElement;
    host.before(this.selectionBar);
    this.listenForSelection(host, signal);
    host.addEventListener('keydown', event => {
      if (!this.tagShortcut(event)) this.dossierSelection.key(event);
    }, { capture: true, signal });
    for (const [key, label] of KNOWLEDGE_SECTIONS) {
      // The outcome owns a separately paged Notebook with its own write permission.
      if (key === 'notebook' && this.handles?.topic?.kind === 'conversation') continue;
      const part = this.sections.get(key);
      part.name.firstChild.textContent = label;
      part.summary.tabIndex = -1;
      part.details.open = true;
      part.details.hidden = true;
      part.details.toggleAttribute('data-resource-expanded', expanded.includes(key));
      part.drawn = null;
      part.railSlot = this.doc.createComment(key);
      part.details.replaceWith(part.railSlot);
      host.append(part.details);
    }
    status.append(this.message, this.retry, announcement);
    this.stale = true;
    return this.reload('initial');
  }
  unmountKnowledgeResources() {
    if (!this.knowledgeResources) return;
    this.knowledgeResourceKeys.abort();
    this.dossierSelection.moveTo(this.host);
    this.knowledgeSelectionTree = null;
    this.selectionBarOrigin.append(this.selectionBar);
    this.selectionBarOrigin = null;
    this.knowledgeResources = null;
    this.imageMenus.reset();
    this.notebookMenus.reset();
    if (this.handles?.pickedTag?.()) this.links.resetScope();
    else this.links.close(false);
    for (const [key] of KNOWLEDGE_SECTIONS) {
      const part = this.sections.get(key);
      if (!part.railSlot) continue;
      // The same records need different rows and controls back in the rail.
      part.drawn = null;
      part.details.hidden = true;
      part.railSlot.replaceWith(part.details);
      part.railSlot = null;
      part.name.firstChild.textContent = part.label;
      part.summary.removeAttribute('tabindex');
      delete part.details.dataset.resourceExpanded;
    }
    this.host.append(this.message, this.retry);
    this.retireReads();
    this.lastFound = null;
    this.stale = true;
    if (!this.handles?.pickedTag?.()) for (const [key] of SECTIONS) this.sections.get(key).details.hidden = true;
  }
  readingVisible() { return this.shows() || this.knowledgeResources?.isConnected; }
  // A run starts: on a topic or a Conversation the rail shows, and the page's
  // header gets the button that opens it where it is not beside the page.
  begin(feed, route = null) {
    this.notebookPage = null;
    this.unmountKnowledgeResources();
    this.close(false);
    this.host.toggleAttribute('data-topic-dock', route?.kind === 'topic');
    const shown = feed && route?.kind !== 'workspace';
    this.host.hidden = !shown;
    this.unlisten?.(); this.unlisten = null; this.handles = null;
    for (const creator of this.creators.values()) creator.remove();
    this.notebookCreated?.clear(); this.newNotebookRows?.clear();
    this.creators.clear(); this.notebookWant = NOTEBOOK_PAGE; this.buildWant = BUILD_PAGE;
    this.filesWant = 24; this.filesFrom = null;
    this.retireReads();
    this.clear();
    if (!shown) { this.control()?.remove(); return; }
    const row = this.doc.querySelector('#main .eyebrow-row');
    if (row && !this.control()) {
      const icon = glyph('right-rail', this.doc, 22);
      icon.classList.add('things-open-glyph');
      const label = element(this.doc, 'span', { className: 'things-open-label', textContent: 'Pipeline & pages' });
      const button = element(this.doc, 'button', { type: 'button', id: 'things-open', className: 'things-open' }, icon, label);
      button.setAttribute('aria-label', label.textContent);
      button.setAttribute('aria-controls', 'things'); button.setAttribute('aria-expanded', 'false');
      button.onclick = () => (this.isOpen() ? this.close(true) : this.open());
      row.append(button);
    }
  }
  ready(handles) {
    if (handles.route?.kind !== 'topic') { this.begin(false, handles.route); return; }
    if (!handles.topic) return;
    // Core sends media carrier changes only to human readers.
    if (handles.bootstrap.actor_kind !== 'human') this.kept.delete(handles.topic.id);
    this.handles = handles;
    this.openingNotebook = this.shows() ? handles.openingNotebook : null;
    if (handles.openDossiers) {
      handles.openDossiers.archiveRow = (root, callbacks) => this.dossierSetMenu.archiveRow(root, callbacks);
      handles.openDossiers.archiveShortcut = (row, ids) => this.dossierSetMenu.shortcut(row, ids, 'aside');
      handles.openDossiers.hideDossiers = (args, feedback) => this.dossierSetMenu.hideDossiers(args, feedback);
    }
    this.folds ??= new SectionFolds(this.storage, `aim-next.things.${handles.bootstrap.instance_id}.${handles.bootstrap.actor}`);
    this.clear();
    const dossiers = this.sections.get('dossiers');
    if (dossiers) handles.openDossiers?.mountRail(dossiers, this.folds.isOpen('dossiers'),
      () => this.shows() && dossiers.details.getClientRects().length > 0);
    this.unlisten = handles.live?.listen(event => { if (refreshesContent(event)) this.changed('commit'); }) ?? null;
    // A new Notebook page starts from the pencil beside this section's heading
    // (docs/notebook-pages.md): always this topic's. It goes as the next run begins.
    const details = this.sections.get('notebook').details, make = handles.notebookCreate;
    if (make && handles.topic.kind !== 'conversation')
      this.creators.set('topic', make(details, { kind: 'topic', id: handles.topic.id }));
    for (const creator of this.creators.values()) creator.setAvailable(false);
    this.stale = true;
    if (this.readingVisible()) this.reload();
  }
  clearPickedTag() {
    const key = this.handles?.pickedTag?.()?.key;
    if (!key) return;
    this.handles.clearTag?.();
    const switches = [...this.host.querySelectorAll('.tag-switch')];
    const control = switches.find(button => button.dataset.tagKey === key) ?? switches[0];
    if (control) control.focus({ preventScroll: true });
    else if (this.isOpen()) this.closer.focus({ preventScroll: true });
    else this.tree.focus();
  }
  tagChanged(reload = true) {
    const tag = this.handles?.readable?.() === false ? null : this.handles?.pickedTag?.();
    const previous = this.resourceTagKey ?? null;
    this.resourceTagKey = tag?.key ?? null;
    if (reload && previous !== this.resourceTagKey) {
      this.retireReads();
      this.notebookWant = NOTEBOOK_PAGE; this.notebookFrom = null;
      this.filesWant = 24; this.filesFrom = null;
      this.imageMenus?.reset(); this.imageReturn = null; this.links?.resetScope(); this.notebookMenus?.reset();
      for (const [key] of SECTIONS) {
        const part = this.sections.get(key);
        part.drawn = null; part.details.hidden = true;
        part.body.replaceChildren();
        part.sum.textContent = '';
      }
      for (const creator of this.creators.values()) creator.setAvailable(false);
      this.nothing.hidden = true;
      this.changed();
    }
    this.tagBar.hidden = !tag;
    if (!tag) {
      this.tagStatus.textContent = '';
      return;
    }
    const count = `${tag.count_more ? '100+' : tag.count} here`;
    const status = `Tagged “${tag.name}”, ${count}`;
    this.tagName.textContent = tag.name;
    this.tagCount.textContent = count;
    if (this.tagStatus.textContent !== status) this.tagStatus.textContent = status;
  }
  changed(openingTrigger = 'recorded') {
    this.stale = true;
    if (this.readingVisible() && this.doc.visibilityState === 'visible') this.reload(openingTrigger);
  }
  // The page has read its topic again, or can no longer read it. A topic it
  // can no longer read is hidden at once, as the page hides its messages:
  // what the rail shows and keeps of it goes before anything is read again.
  topicChanged() {
    if (!this.handles) return;
    const id = this.handles.topic?.id;
    if (this.handles.readable?.() === false) {
      if (id) this.kept.delete(id); else this.kept.clear();
      this.retireReads(); this.clear();
    } else if (this.handles.openDossiers && this.sections.get('dossiers').details.hidden) {
      const dossiers = this.sections.get('dossiers');
      this.handles.openDossiers.mountRail(dossiers, this.folds.isOpen('dossiers'),
        () => this.shows() && dossiers.details.getClientRects().length > 0);
    }
    this.changed();
  }
  // A message was edited (docs/message-edit.md): its words, and the previews, pull requests and lines read from
  // them, are kept with the version of its topic, which an edit does not move. Each place holding it is read again.
  messageEdited(id) {
    this.pendingMessages?.add(id);
    let held = false;
    if (this.keptKnowledgeFiles?.images.some(image => image.source_ref?.id === id) ||
        this.knowledgeResources && this.lastFound?.images?.some(image => image.source_ref?.id === id)) {
      this.filesChanged();
      held = true;
    }
    for (const [place, kept] of this.kept) {
      if (kept.value.images?.some(image => image.source_ref?.id === id)) {
        this.filesChanged(place);
        held = true;
        continue;
      }
      if (!kept.value.messages.some(message => message.id === id)) continue;
      this.filesChanged(place);
      held = true;
    }
    return held;
  }
  notebookTagsChanged() { this.changed(); }
  filesChanged(id = this.topicId) {
    if (id) this.kept.delete(id); else this.kept.clear();
    if (id && id !== this.topicId) return;
    this.keptKnowledgeFiles = null;
    this.retireReads();
    this.changed();
  }
  fileWorkspaceChanged(workspaceId) {
    for (const [id, kept] of this.kept) {
      if (kept.value.place.workspaceId === workspaceId) this.kept.delete(id);
    }
    if (this.handles?.workspaceId === workspaceId) this.filesChanged(this.topicId);
  }
  shown() { if (this.handles && this.stale && this.readingVisible()) this.reload(); }
  // Nothing of the topic before stays on screen: every section goes,
  // with its words, until this one's read lands.
  clear() {
    this.tagChanged(false);
    this.dossierSelection?.clear(true);
    this.dossierSetMenu?.reset();
    this.imageMenus?.reset(); this.imageReturn = null; this.links?.reset(); this.notebookMenus?.reset();
    this.files?.paint();
    for (const part of this.sections.values()) { part.drawn = null; part.details.hidden = true; part.body.replaceChildren(); part.sum.textContent = ''; }
    for (const creator of this.creators.values()) creator.setAvailable(false);
    this.nothing.hidden = true; this.message.hidden = true; this.retry.hidden = true;
    this.lastFound = null;
    this.keptKnowledgeFiles = null;
    this.knowledgeFilesProgress = null;
    this.filesFrom = null;
    this.otherReadFailed = this.onlyUnreached = false;
    this.drawnOnce = false; this.holder.setAttribute('aria-busy', 'true');
  }
  get topicId() { return this.handles?.topic?.id ?? null; }
  retireReads() {
    this.serial++;
    // Clear notices and release a waiting load immediately on a scope change.
    this.readScope?.abort();
  }
  // Everything the sections show, read again, through the run that is up
  // (its reads still waiting when it goes are never sent). A read overtaken
  // by a newer one, or by a move, says nothing; one that fails keeps what was
  // shown and offers Try again.
  async load(openingTrigger = 'initial') {
    const landing = swipeLanding(this.doc?.defaultView);
    if (landing) await landing;
    const handles = this.handles;
    if (!handles) return true;
    const openingNotebook = this.openingNotebook;
    this.openingNotebook = null;
    this.retireReads();
    const { signal } = this.readScope = new AbortController();
    const serial = this.serial, workspace = handles.workspaceId, topicId = this.topicId;
    const current = () => serial === this.serial && handles === this.handles;
    // Give the visible rail a foreground turn, one read at a time per page.
    // Keep room for the feed and other clients, and skip reads overtaken by a move.
    let tail = Promise.resolve();
    const view = (name, args) => displayRead(handles.api, name, args, () => {
      const next = tail.then(() => {
        if (serial !== this.serial || handles !== this.handles) throw Error('The rail read was superseded.');
        const readClass = this.readingVisible() && this.doc.visibilityState === 'visible' ? 'foreground' : 'background';
        return handles.view(name, args, readClass, current, openingTrigger);
      });
      tail = next.catch(() => {});
      return next;
    }, { signal, whileBusy: current });
    this.stale = false;
    // A topic the page can no longer read (its updates refused) is not read here either.
    const readable = id => id !== handles.topic?.id || handles.readable?.() !== false;
    const tag = this.knowledgeResources ? null : handles.pickedTag?.();
    const conversation = handles.topic?.kind === 'conversation';
    if (!conversation && this.host.getAttribute('data-topic-dock') !== null && !tag && !this.knowledgeResources) {
      for (const [key] of SECTIONS) this.sections.get(key).details.hidden = true;
      this.lastFound = null;
      this.holder.removeAttribute('aria-busy');
      this.nothing.hidden = this.message.hidden = this.retry.hidden = true;
      this.drawnOnce = true;
      return true;
    }
    const pipeline = settle(tag || this.knowledgeResources ? Promise.resolve(null) : this.readPipeline(view, workspace));
    const tools = tag || !readable(topicId) ? settle(Promise.resolve(null))
      : settle(view('topic_tools', { topic_id: topicId }).then(answer => answer.linked.map(tool => ({ ...tool, home: tool.home_workspace_id }))));
    const notebook = conversation || !readable(topicId) ? settle(Promise.resolve(null)) :
      settle(this.readNotebook(view, { kind: 'topic', id: topicId },
        this.knowledgeResources ? Infinity : this.notebookWant, openingNotebook, tag));
    const links = this.links ? settle(readable(topicId) ? this.links.read(handles, view, tag) : Promise.resolve(null)) : settle(Promise.resolve(undefined));
    const places = [this.topicPlace(handles)].filter(place => readable(place.id));
    if (serial !== this.serial || handles !== this.handles) return true;
    const otherSections = Promise.all([pipeline, notebook, tools, links]);
    const reads = places.map(place => settle(this.knowledgeResources ? this.readKnowledgeFileShelf(view, place, tools, otherSections)
      : tag ? this.readTaggedFiles(view, place, tag) : this.readPlace(view, place, 24, tools)));
    const [[pipe, notes, toolsRead, linksRead], found] = await Promise.all([otherSections, Promise.all(reads)]);
    if (serial !== this.serial || handles !== this.handles) return true;
    const failed = [pipe, notes, toolsRead, linksRead, ...found].filter(read => read.error && !denied(read.error));
    if (!readable(topicId) || denied(toolsRead.error) ||
        this.knowledgeResources && denied(found[0]?.error)) {
      this.kept.delete(topicId); this.clear(); return true;
    }
    // A read already in progress at lift can also finish during the swipe.
    // Clear revoked access immediately above, then hold ordinary paints.
    const arriving = swipeLanding(this.doc?.defaultView);
    if (arriving) {
      await arriving;
      if (!current() || !readable(topicId)) return true;
    }
    const messages = found.flatMap(read => read.value ? read.value.messages.map(message => ({ ...message, place: read.value.place })) : []);
    const images = found.flatMap(read => (read.value?.images ?? []).map(image => ({ ...image, place: read.value.place })));
    this.paint({ topicId, tag, pipeline: pipe.value ?? (pipe.error ? undefined : null), notebook: notes.value === null ? null : notes.value?.items ?? (notes.error ? undefined : []),
      links: linksRead.value ?? (linksRead.error && denied(linksRead.error) ? null : undefined),
      notebookMayWrite: notes.value?.reader_may_write === true, notebookNext: notes.value?.next ?? null,
      messages, images: found[0]?.error ? undefined : images,
      imagesNext: found[0]?.value?.imagesNext ?? null,
      filesCount: found[0]?.value?.filesCount ?? null,
      tools: toolsRead.value === null ? [] : toolsRead.value ?? (toolsRead.error ? undefined : []) });
    this.drawnOnce = true;
    this.holder.removeAttribute('aria-busy');
    this.otherReadFailed = failed.length > 0;
    this.onlyUnreached = failed.every(read => unreached(read.error));
    this.paintReadStatus();
    return !this.otherReadFailed;
  }
  paintReadStatus() {
    const linksError = this.handles?.sharedLinks?.error;
    const failed = this.otherReadFailed || Boolean(linksError);
    const covered = this.message.ownerDocument.documentElement.hasAttribute('data-reconnecting') &&
      (this.onlyUnreached || !this.otherReadFailed) && (!linksError || linksError.unreached);
    this.message.hidden = this.retry.hidden = !failed || covered;
    if (failed) setWords(this.message, 'Some of this could not be read just now; what shows is what was read last.');
  }

  // The open topic alone, at the version the page last read it at (it says when that moves: topicChanged).
  topicPlace(handles) {
    const topic = handles.currentTopic?.() ?? handles.topic;
    return { id: topic.id, title: topic.title, version: topic.version, workspaceId: handles.workspaceId };
  }
  // One place's newest messages and its images, read again only when its
  // topic has moved on since (a message, a state), so a commit elsewhere
  // reads nothing here.
  async readPlace(view, place, limit, topicAccess) {
    const serial = this.serial;
    const covered = () => this.handles?.fileChangesCovered?.() ?? true;
    const kept = this.kept.get(place.id);
    if (kept && place.version !== undefined && kept.version === place.version && kept.limit === limit) {
      // The already-required tools read confirms access after the route's
      // opening snapshot. A cached pair cannot replace that authorization.
      if (!covered()) await this.handles?.awaitFileChanges?.();
      const accessError = (await topicAccess)?.error;
      if (accessError && readFailure(accessError).kind !== 'retry') throw accessError;
      if (serial !== this.serial) throw Error('The rail read was superseded.');
      if (!accessError && covered() && this.kept.get(place.id) === kept) return { ...kept.value, place };
    }
    const keep = this.handles?.fileChangesTracked?.() ?? true;
    // Message-scoped changes do not identify their topic. Match changes
    // that arrive during a read against the messages it actually returned.
    const pending = this.pendingMessages = new Set();
    const [messages, images] = await Promise.allSettled([
      this.handles?.sharedLinks ? Promise.resolve({ items: [] }) :
        view('topic_messages', { topic_id: place.id, direction: 'before', limit: MESSAGES }),
      view('topic_images', { topic_id: place.id, limit, include_files: true }),
    ]);
    if (this.pendingMessages === pending) this.pendingMessages = null;
    // The pass owns both reads even if one fails. A queued reload starts
    // only after the other has settled, and a partial pair never enters kept.
    if (messages.status === 'rejected') throw messages.reason;
    if (images.status === 'rejected') throw images.reason;
    const value = { place, messages: messages.value.items ?? [],
      images: (images.value.items ?? []).filter(image => image.topic_id === place.id) };
    if (serial === this.serial && (value.messages.some(message => pending.has(message.id)) ||
        value.images.some(image => pending.has(image.source_ref?.id)))) {
      this.filesChanged(place.id);
      throw Error('The rail read was superseded.');
    }
    if (keep && serial === this.serial) this.kept.set(place.id, { version: place.version, limit, value });
    return value;
  }
  async readTaggedFiles(view, place, tag) {
    const images = [], want = this.filesWant;
    let cursor = null;
    do {
      const limit = Math.min(24, want - images.length);
      const answer = await view('topic_files_by_tag', { topic_id: place.id, name: tag.name, limit,
        ...(cursor !== null ? { cursor } : {}) });
      const next = answer.next_cursor, last = answer.items?.at?.(-1);
      const validCursor = next === null || Array.isArray(next) && next.length === 2 &&
        Number.isSafeInteger(next[0]) && next[0] > 0 && typeof next[1] === 'string' && next[1] === last?.attachment?.id &&
        (cursor === null || next[0] < cursor[0] || next[0] === cursor[0] && afterId(cursor[1], next[1]));
      if (answer.topic_id !== place.id || answer.key !== tag.key || !Array.isArray(answer.items) ||
          answer.items.length > limit || !validCursor || answer.items.some(row => row?.topic_id !== place.id ||
            typeof row.attachment?.id !== 'string' || !row.attachment.id || row.source_ref?.kind !== 'message' ||
            typeof row.source_ref.id !== 'string' || !row.source_ref.id))
        throw Error('Could not confirm the tagged Files page.');
      images.push(...answer.items);
      cursor = next;
    } while (cursor !== null && images.length < want);
    return { place, messages: [], images, imagesNext: cursor };
  }
  async readKnowledgeFiles(view, place, cursor = null) {
    const answer = await view('topic_files', { topic_id: place.id, limit: 24, ...(cursor === null ? {} : { cursor }) });
    const next = answer.next_cursor, last = answer.items?.at?.(-1);
    const validCursor = next === null || validFileCursor(next) &&
      (next[1] === null || typeof next[1] === 'string' && next[0] === last?.cursor?.[0] &&
        next[1] === last?.attachment?.id) &&
      (cursor === null || olderFileCursor(next, cursor));
    const exact = answer.total !== undefined;
    const count = exact ? answer.total : answer.total_at_least;
    if (answer.topic_id !== place.id || !Array.isArray(answer.items) || answer.items.length > 24 ||
        !validCursor || answer.items.some((row, index, rows) => row?.topic_id !== place.id ||
          typeof row.attachment?.id !== 'string' || !row.attachment.id || row.source_ref?.kind !== 'message' ||
          typeof row.source_ref.id !== 'string' || !row.source_ref.id || !validFileCursor(row.cursor) ||
          row.cursor[1] !== row.attachment.id ||
          (index > 0 ? !olderFileCursor(row.cursor, rows[index - 1].cursor) :
            cursor !== null && !olderFileCursor(row.cursor, cursor))) ||
        next !== null && next[1] === null && last && !olderFileCursor(next, last.cursor) ||
        cursor === null && (!Number.isSafeInteger(count) || count < answer.items.length))
      throw Error('Could not confirm the Files page.');
    return { place, messages: [], images: answer.items, imagesNext: next,
      filesCount: cursor === null ? knowledgeFileCount(count, exact) : null };
  }
  async readKnowledgeFileShelf(view, place, topicAccess, otherSections) {
    const serial = this.serial, kept = this.keptKnowledgeFiles;
    const current = () => serial === this.serial && this.handles?.readable?.() !== false;
    const covered = () => this.handles?.fileChangesCovered?.() ?? true;
    let shelf = null;
    if (kept?.place.id === place.id && place.version !== undefined && kept.place.version === place.version) {
      if (!covered()) await this.handles?.awaitFileChanges?.();
      const accessError = (await topicAccess)?.error;
      if (accessError && readFailure(accessError).kind !== 'retry') throw accessError;
      if (!current()) throw Error('The Files read was superseded.');
      if (!accessError && covered() && this.keptKnowledgeFiles === kept) shelf = kept;
    }
    const pending = this.pendingMessages = new Set();
    try {
      shelf ??= await this.readKnowledgeFiles(view, place);
      // The reader can open All files on the old rows while any shelf is
      // loading. Use the requested position once those reads have settled.
      await otherSections;
      const accessError = (await topicAccess)?.error;
      if (denied(accessError)) throw accessError;
      if (!current()) throw Error('The Files read was superseded.');
      const progress = this.knowledgeFilesProgress;
      const needsMore = cursor => cursor !== null && progress && (progress.advance
        ? !olderFileCursor(cursor, progress.through)
        : olderFileCursor(progress.through, cursor));
      if (shelf === kept && !progress?.advance && !needsMore(shelf.imagesNext)) return shelf;
      const images = [...shelf.images];
      const ids = new Set(images.map(image => image.attachment.id));
      let { imagesNext, filesCount } = shelf;
      // Replaying a saved boundary must not extend it. Only a new search
      // or an explicit request for more can look past an empty window.
      let emptyWindows = !progress && !images.length ? 1 : 0;
      while (imagesNext !== null && (needsMore(imagesNext) || emptyWindows > 0 && emptyWindows < EMPTY_FILE_WINDOWS)) {
        if (!current()) throw Error('The Files read was superseded.');
        const read = () => this.readKnowledgeFiles(view, place, imagesNext);
        const page = await read().catch(error => {
          if (!current() || readFailure(error).kind !== 'retry') throw error;
          return read();
        });
        for (const image of page.images) {
          const id = image.attachment.id;
          if (ids.has(id)) continue;
          ids.add(id);
          images.push(image);
        }
        imagesNext = page.imagesNext;
        emptyWindows = !page.images.length && (!progress || progress.advance) && !needsMore(imagesNext)
          ? emptyWindows + 1 : 0;
      }
      if (!current()) throw Error('The Files read was superseded.');
      if (progress && !progress.advance && olderFileCursor(imagesNext, progress.through)) {
        // A replay may read past the saved boundary. Leave that tail for
        // Show more so another text-only refresh cannot remove those rows.
        const tail = images.findIndex(image => olderFileCursor(image.cursor, progress.through));
        if (tail !== -1) images.length = tail;
        if (tail !== -1 || imagesNext !== null) imagesNext = progress.through;
      }
      const changed = imagesNext === null &&
        (filesCount.exact ? images.length !== filesCount.count : images.length < filesCount.count);
      if (changed || images.some(image => pending.has(image.source_ref.id))) {
        this.filesChanged(place.id);
        throw Error('The Files read was superseded.');
      }
      if (!filesCount.exact) {
        const exact = imagesNext === null;
        const count = exact ? images.length : Math.max(filesCount.count, images.length);
        filesCount = knowledgeFileCount(count, exact);
      }
      if (progress?.advance && this.knowledgeFilesProgress === progress)
        this.knowledgeFilesProgress = { through: imagesNext, advance: false };
      shelf = { ...shelf, images, imagesNext, filesCount };
      if (this.handles?.fileChangesTracked?.() !== false) this.keptKnowledgeFiles = shelf;
      return shelf;
    } finally {
      if (this.pendingMessages === pending) this.pendingMessages = null;
    }
  }
  async moreKnowledgeFiles(button, cursor, imageCount) {
    const host = this.knowledgeResources, handles = this.handles;
    if (!host || button.disabled) return;
    const hadFocus = this.doc.activeElement === button;
    this.knowledgeFilesProgress = { through: cursor, advance: true };
    button.disabled = true;
    try {
      await this.reload();
    } finally {
      button.disabled = false;
    }
    if (hadFocus && this.doc.activeElement === this.doc.body && this.knowledgeResources === host &&
        this.handles === handles && handles.readable?.() !== false) {
      const part = this.sections.get('images');
      const expanded = part.details.hasAttribute('data-resource-expanded');
      const target = !expanded && imageCount ? null : button.isConnected ? button :
        part.body.querySelectorAll('[data-rail-image], [data-rail-file]')[imageCount] ??
        part.body.querySelector('.knowledge-files-next');
      (target ?? part.body.querySelector('.knowledge-resource-more') ?? part.summary)?.focus({ preventScroll: true });
    }
  }
  // The Notebook's pages from its first, as many as the person has asked for
  // (NOTEBOOK_PAGE, and as many again for each More pages), in Core's pages;
  // next says whether there are more, and whether the reader may write in it
  // comes with the first page.
  async readNotebook(view, owner_scope, want = this.notebookWant, opening = null, tag = null) {
    const items = [], most = this.handles?.pageMax ?? NOTEBOOK_PAGE;
    const name = tag ? 'topic_pages_by_tag' : 'memory_items';
    const scope = tag ? { topic_id: owner_scope.id, name: tag.name } : { owner_scope };
    let cursor = null, mayWrite;
    do {
      const limit = Math.max(1, Math.min(most, want - items.length));
      const first = !tag && opening && cursor === null && limit === NOTEBOOK_PAGE ? await opening : null;
      const answer = first ?? await view(name, { ...scope, limit, ...(cursor === null ? {} : { cursor }) });
      const next = answer.next_cursor;
      if (tag && (answer.topic_id !== scope.topic_id || answer.key !== tag.key ||
          !Array.isArray(answer.items) || answer.items.length > limit ||
          next !== null && (!Number.isSafeInteger(next) || next <= (cursor ?? 0) || answer.items.length === 0)))
        throw Error('Could not confirm the tagged Notebook page.');
      items.push(...(answer.items ?? [])); cursor = next ?? null; mayWrite ??= answer.reader_may_write;
    } while (cursor !== null && items.length < want);
    if (!tag && this.notebookCreated?.size) {
      const recent = await Promise.all([...this.notebookCreated].map(async id => {
        const listed = items.find(item => item.id === id);
        if (listed) return listed;
        if (cursor === null) return null;
        try {
          const source = await view('memory_current', { item_id: id });
          if (!source.deleted && source.source_ref?.kind === 'memory' && source.source_ref.id === id &&
            source.owner_scope?.kind === owner_scope.kind && source.owner_scope.id === owner_scope.id)
            return { ...source, id, revision: source.source_ref.revision };
        } catch (error) { if (!denied(error)) throw error; }
        return null;
      }));
      items.unshift(...recent.filter(Boolean).reverse().map(item => {
        const index = items.findIndex(row => row.id === item.id);
        if (index !== -1) items.splice(index, 1);
        return item;
      }));
    }
    return { items, next: cursor, reader_may_write: mayWrite };
  }
  createdNotebookPage(id) {
    if (!this.handles || this.handles.readable?.() === false) return;
    (this.notebookCreated ??= new Set()).add(id);
    (this.newNotebookRows ??= new Set()).add(id);
    if (this.notebookCreated.size > NOTEBOOK_PAGE) {
      const oldest = this.notebookCreated.values().next().value;
      this.notebookCreated.delete(oldest);
      this.newNotebookRows.delete(oldest);
    }
    this.sections.get('notebook').details.open = true;
    this.changed();
  }
  notebookName(item) { return item.title || 'Notebook page'; }

  setNotebookPage(id) {
    this.notebookPage = id;
    for (const link of this.sections.get('notebook').body.querySelectorAll('a.row[data-page-id]')) {
      if (link.dataset.pageId === id) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }
  // A deliberate Note choice needs every destination, including pages beyond
  // the rail's More boundary. Same scoped reader/order, bounded calls, no poll.
  async notebookPages(topicId) {
    const handles = this.handles;
    if (!handles || this.topicId !== topicId || handles.readable?.() === false) throw Error('This topic is no longer available.');
    const answer = await this.readNotebook((name, args) => handles.view(name, args, 'foreground'), { kind: 'topic', id: topicId }, Infinity);
    if (handles !== this.handles || handles.readable?.() === false) throw Error('This topic is no longer available.');
    return answer.items.map(item => ({ id: item.id, name: this.notebookName(item) }));
  }
  async readPipeline(view, workspace) {
    const now = await view('pipeline', { workspace_id: workspace, section: 'now', limit: 100 });
    if (now.pipeline === null) return null;
    const next = await view('pipeline', { workspace_id: workspace, section: 'next', limit: 20 });
    // A pipeline that is on has Build topics (item 297); Core lists none for one that is off.
    const builds = now.pipeline?.enabled ? await this.readBuilds(view, workspace) : { items: [], next: null, fresh: 0 };
    return { now, next, builds };
  }
  // The outcome's Build topics not Done, from the first, as many as the
  // person has asked for (BUILD_PAGE, and as many again for each More topics),
  // in Core's pages and order; next says whether there are more, fresh how
  // many messages in all of them are new to the reader (Core's builds), and
  // building the ones a piece is being built in, whatever page they are on.
  // The reader's own order of the outcome's topics, which every page carries,
  // is learned as the outline learns it (outline-order.mjs).
  async readBuilds(view, workspace) {
    const items = [], want = this.buildWant, most = this.handles?.pageMax ?? BUILD_PAGE;
    let cursor = '', fresh = 0, building = null;
    do {
      const answer = await view('workspace_topics', { workspace_id: workspace, build: true, limit: Math.max(1, Math.min(most, want - items.length)), cursor });
      items.push(...(answer.items ?? [])); cursor = answer.next_cursor ?? null;
      fresh = Number.isSafeInteger(answer.builds?.unread) && answer.builds.unread > 0 ? answer.builds.unread : 0;
      building = Array.isArray(answer.building) ? answer.building : null;
      book.learn(scopeOf(workspace), orderOf(answer));
    } while (cursor !== null && items.length < want);
    return { items, next: cursor, fresh, building };
  }
  // Each section's words, drawn only when they change, so the pointer's hover
  // and focus stay where they were. A section takes its kept fold as it
  // appears, and is left as the person has it after that.
  sharedLinksChanged(source) {
    if (this.readingVisible() && this.handles?.sharedLinks === source && this.lastFound?.topicId === this.topicId) {
      this.paint(this.lastFound);
      this.paintReadStatus();
    }
  }
  paint(found) {
    this.lastFound = found;
    const reader = this.handles.bootstrap.actor, nowMs = clock.now();
    const items = found.pipeline ? this.pipelineRows(found.pipeline, book.ids(scopeOf(this.handles.workspaceId))) : null;
    const shared = this.handles.sharedLinks;
    const fromTopic = shared?.rows.filter(row => row.topic_first).map(row => ({
      ...row, title: row.topic_title ?? row.title, message: row, shared: row,
    }));
    const { previews, prs } = fromTopic ? {
      previews: this.knowledgeResources ? fromTopic : fromTopic.filter(row => row.kind !== 'PR'),
      prs: this.knowledgeResources || found.tag ? [] : fromTopic.filter(row => row.kind === 'PR').map(row => ({ ...row, href: row.url })),
    } : thingsIn(found.messages);
    this.files?.paint();
    // The pencil of the Notebook listed shows only to someone Core lets write it (reader_may_write).
    if (found.notebook !== undefined) for (const creator of this.creators.values()) creator.setAvailable(found.notebook !== null && found.notebookMayWrite);
    const shown = {
      pipeline: found.pipeline === undefined ? undefined : this.pipelineSection(items, found, nowMs),
      waiting: items ? this.waitingSection(waitingFor({ reader, now: items.now, next: items.next, topic: found.topicId }), nowMs) : null,
      notebook: found.notebook === undefined ? undefined : this.notebookSection(this.knowledgeResources && found.notebook
        ? [...found.notebook].sort((a, b) => (b.seq ?? Number.MAX_SAFE_INTEGER) - (a.seq ?? Number.MAX_SAFE_INTEGER))
        : found.notebook, found),
      previews: this.links ? this.links.section(found.tag ? [] : previews, found.links) : this.linkSection(previews, nowMs, reader, preview => preview.url),
      prs: this.linkSection(prs, nowMs, reader, pr => pr.href, 'Whether each is open or merged is not recorded here.'),
      images: found.images === undefined ? undefined : this.imageSection(found.images, reader, found.imagesNext, found.filesCount),
      tools: found.tools === undefined ? undefined : this.toolSection(found.tools),
    };
    const focusedImage = this.doc.activeElement?.matches?.('img.image-thumb')
      ? this.doc.activeElement.closest('[data-rail-image]')?.dataset.railImage : null;
    const linkFocus = this.links?.focusKey();
    const emptyTagged = found.tag && {
      notebook: found.notebook?.length === 0,
      previews: found.links?.items?.length === 0,
      images: found.images?.length === 0,
    };
    let any = false;
    for (const [key] of SECTIONS) {
      const part = this.sections.get(key);
      let section = shown[key];
      if (emptyTagged && emptyTagged[key]) {
        section = { sum: '0', key: 'tag-empty:' + found.tag.key,
          node: () => element(this.doc, 'p', { className: 'things-quiet', textContent: noTagMatches(found.tag) }) };
      }
      const resource = this.knowledgeResources?.contains(part.details);
      if (resource && !section && section !== undefined && (key !== 'notebook' || found.notebook !== null) &&
          (key !== 'previews' || found.links !== null)) {
        const empty = { notebook: 'No pages yet', images: 'No files yet', previews: 'No links yet' };
        section = { sum: '0', key: 'empty-knowledge:' + key,
          node: () => element(this.doc, 'p', { className: 'things-quiet', textContent: empty[key] }) };
      }
      if (section === undefined) {
        any ||= !part.details.hidden && part.drawn !== 'note-none';
        continue;
      }
      const hidden = !section;
      const appears = part.details.hidden && !hidden;
      if (part.details.hidden !== hidden) part.details.hidden = hidden;
      if (hidden) {
        part.drawn = null;
        if (part.body.firstChild) part.body.replaceChildren();
        continue;
      }
      // An empty Notebook kept for its pencil is not something the place refers to.
      if (section.key !== 'note-none') any = true;
      setWords(part.sum, resource ? key === 'images' ? found.filesCount?.label ?? '' : section.sum || '0' : section.sum);
      if (part.drawn !== section.key) {
        part.drawn = section.key;
        part.body.replaceChildren(section.node());
        if (resource) this.paintResourceMore(key, part, found);
      }
      if (appears) part.details.open = resource || Boolean(found.tag) || this.folds.isOpen(key);
    }
    // More pages and More topics, pressed with the focus on them, hand the focus to the first row they brought once they have gone.
    const brought = this.notebookFrom === null ? null : this.sections.get('notebook').body.querySelectorAll('.things-list a.row')[this.notebookFrom];
    if (brought) {
      this.notebookFrom = null;
      if (!this.doc.activeElement || this.doc.activeElement === this.doc.body) brought.focus();
    }
    const fileFrom = this.filesFrom === null ? null :
      this.sections.get('images').body.querySelectorAll('[data-rail-image], [data-rail-file]')[this.filesFrom];
    if (fileFrom) {
      this.filesFrom = null;
      if (!this.doc.activeElement || this.doc.activeElement === this.doc.body) fileFrom.focus({ preventScroll: true });
    }
    const builtFrom = this.buildFrom === null ? null : [...this.sections.get('pipeline').body.querySelectorAll('.pipe-builds a.row')].find(row => !this.buildFrom.has(row.getAttribute('href')));
    if (builtFrom) {
      this.buildFrom = null;
      if (!this.doc.activeElement || this.doc.activeElement === this.doc.body) builtFrom.focus();
    }
    if (focusedImage && this.doc.activeElement === this.doc.body) {
      const row = [...this.sections.get('images').body.querySelectorAll('[data-rail-image]')]
        .find(tile => tile.dataset.railImage === focusedImage);
      (row?.querySelector('img.image-thumb:not([hidden])') ?? row)?.focus({ preventScroll: true });
    }
    this.links?.restoreFocus(linkFocus);
    if (this.knowledgeSelectionTree) this.dossierSelection.sync(this.knowledgeSelectionTree.list());
    if (this.nothing.hidden !== any) this.nothing.hidden = any;
    setWords(this.nothing, 'This topic refers to nothing yet.');
  }
  paintResourceMore(key, part, found) {
    const filesCount = key === 'images' ? found.filesCount : null;
    const list = part.body.querySelector('.things-list, .things-thumbs');
    if (!list || list.childElementCount <= 3 && !(filesCount && found.imagesNext !== null)) {
      delete part.details.dataset.resourceExpanded;
      return;
    }
    const more = element(this.doc, 'button', { type: 'button', className: 'things-more knowledge-resource-more' });
    const label = filesCount && !filesCount.exact ? 'All files ›' : `All ${part.sum.textContent} ›`;
    list.id = part.body.id + '-rows';
    more.setAttribute('aria-controls', list.id);
    const paint = () => {
      const expanded = part.details.hasAttribute('data-resource-expanded');
      more.textContent = expanded ? 'Show fewer' : label;
      more.setAttribute('aria-expanded', String(expanded));
    };
    more.onclick = () => {
      if (part.details.toggleAttribute('data-resource-expanded') && filesCount && !this.knowledgeFilesProgress)
        this.knowledgeFilesProgress = { through: found.imagesNext, advance: false };
      paint();
      if (this.dossierSelection.ids.size) this.dossierSelection.sync(this.knowledgeSelectionTree.list());
    };
    paint();
    part.body.append(more);
  }
  pipelineRows({ now, next, builds }, saved = []) {
    const titles = new Map((now.items ?? []).map(item => [item.number, item.title]));
    const pieceTopic = new Map();
    for (const piece of now.pieces ?? []) for (const number of piece.items ?? []) pieceTopic.set(number, piece.topic?.id ?? null);
    const withTopic = item => ({ ...item, pieceTopic: pieceTopic.get(item.number) ?? null });
    return { rows: buildRows(now.pieces, builds?.items, { titles, building: builds?.building ?? null, saved }), more: (builds?.next ?? null) !== null, builds: builds?.items ?? [], fresh: builds?.fresh ?? 0,
      now: (now.items ?? []).map(withTopic), next: (next.items ?? []).map(withTopic), title: now.pipeline?.title ?? 'Pipeline' };
  }
  // The pipeline, and in it the outcome's Build topics (item 297): the outline
  // lists none of them, so they show here, each row carrying what the outline's
  // row would. Live and Next remain on the outcome's pipeline page.
  pipelineSection(items, found, nowMs) {
    const doc = this.doc, workspace = this.handles.workspaceId, reader = this.handles.bootstrap.actor, here = found.topicId;
    if (!items) return null;
    const { now, review, other } = items.rows;
    if (!now.length && !review.length && !other.length) return null;
    const marks = row => row.item ? [row.item.title, row.item.unread, row.item.addressed, row.item.state, row.item.waiting_on, row.item.asks, row.item.state_note, row.item.work, row.item.wait_counts] : null;
    const said = rows => rows.map(row => [row.title, row.topic, row.stage ?? null, row.since ?? null, marks(row), row.topic === here]);
    const key = JSON.stringify(['pipe', said(now), said(review), said(other), items.more]);
    // Folded, the section still says what is new in its Build topics, which no other list shows.
    const sum = [now.find(row => row.topic === here)?.stage ?? '', items.fresh ? `${items.fresh} new` : ''].filter(Boolean).join(' · ');
    // A Build topic's row: its title and what the outline's row would carry after it, then the line under it.
    const topicRow = (row, sub = null) => {
      if (!row.topic) return element(doc, 'span', { className: 'row' }, row.title, sub);
      const question = questionOf(row.item, reader), waiting = hasReaderWait(row.item, reader);
      const link = this.placeLink(topicTarget(row.topic, question, waiting || question ? 'waiting' : null), row.title);
      link.onclick = event => {
        if (!plainClick(event) || !this.handles) return;
        event.preventDefault();
        const badge = landsOnWaiting(event.target), unread = !badge && landsOnUnread(event.target, event);
        const message = !unread && row.item ? nextQuestionOf(row.item, reader) : null;
        const at = unread ? 'unread' : badge || message || waiting ? 'waiting' : null;
        const target = topicTarget(row.topic, message, at);
        if (!this.wide?.matches) this.close(false);
        this.handles.open(target, row.title, link);
      };
      if (row.item) paintMarks(link, row.item, reader, undefined, false);
      if (sub) link.append(sub);
      if (row.topic === here) link.setAttribute('aria-current', 'page');
      return link;
    };
    const group = (label, rows, sub = () => null) => [element(doc, 'div', { className: 'pipe-label', textContent: label }),
      element(doc, 'ul', { className: 'things-list' }, ...rows.map(row => element(doc, 'li', {}, topicRow(row, sub(row)))))];
    return { sum, key, node: () => {
      const box = element(doc, 'div');
      const builds = element(doc, 'div', { className: 'pipe-builds' });
      if (now.length) builds.append(...group('Now', now, row => element(doc, 'span', { className: 'sub' }, row.stage ? element(doc, 'b', { textContent: row.stage }) : 'Waiting for a stage', row.since ? ` · since ${shownTime(row.since, nowMs)}` : '')));
      if (review.length) builds.append(...group('Ready for review', review));
      if (other.length) builds.append(...group('Other Build topics', other));
      if (items.more) {
        // The rest of the Build topics, a page at a time, read again with the rail from then on.
        const more = element(doc, 'button', { type: 'button', className: 'things-more', textContent: 'More topics' });
        more.onclick = () => { this.buildWant = items.builds.length + BUILD_PAGE; this.buildFrom = this.doc.activeElement === more ? new Set([...builds.querySelectorAll('a.row')].map(row => row.getAttribute('href'))) : null; this.reload(); };
        builds.append(more);
      }
      if (builds.childElementCount) box.append(builds);
      box.append(element(doc, 'a', { className: 'pipe-open', href: pipelineHref(workspace), textContent: 'The whole pipeline →' }));
      return box;
    } };
  }
  waitingSection(rows, nowMs) {
    if (!rows.length) return null;
    const doc = this.doc, workspace = this.handles.workspaceId;
    const where = row => row.where.stage ? `${row.where.stage} · since ${shownTime(row.where.since, nowMs)}` : row.where.words;
    return { sum: String(rows.length), key: JSON.stringify(['wait', rows.map(row => [row.what, where(row)])]), node: () => element(doc, 'ul', { className: 'things-list' }, ...rows.map(row => {
      const sub = element(doc, 'span', { className: 'wait-state', textContent: where(row) });
      return element(doc, 'li', {}, element(doc, 'a', { className: 'row', href: pipelineHref(workspace, row.item.number) }, row.what, sub));
    })) };
  }
  notebookSection(items, found) {
    if (!items?.length) {
      // An empty Notebook keeps its heading and New page control.
      return items && this.creators.get('topic')?.available && !this.knowledgeResources
        ? { sum: '', key: 'note-none', node: () => this.doc.createTextNode('') } : null;
    }
    const doc = this.doc, scope = { kind: 'topic', id: found.topicId }, more = found.notebookNext !== null;
    return { sum: `${items.length}${more ? '+' : ''}`, key: JSON.stringify(['note', scope, more, items.map(item => [item.id, item.title, item.revision, item.read_revision, item.draft === true, item.tags])]), node: () => {
      const list = element(doc, 'ul', { className: 'things-list' }, ...items.map(item => {
        const name = this.notebookName(item);
        const link = this.placeLink({ ...scope, page: item.id }, name);
        const title = this.knowledgeResources ? element(doc, 'span', { className: 'knowledge-page-title' }, name) : link;
        if (title !== link) link.replaceChildren(glyph('knowledge', doc, 14), title);
        link.classList.add('ol-page'); link.dataset.pageId = item.id;
        if (this.newNotebookRows?.delete(item.id)) {
          link.classList.add('notebook-row-new');
          link.addEventListener('animationend', () => link.classList.remove('notebook-row-new'), { once: true });
        }
        if (item.id === this.notebookPage) link.setAttribute('aria-current', 'page');
        link.pageTarget = { ...scope, page: item.id }; link.notebookScope = scope;
        paintChanged(title, item);
        const words = openingWords(item.body, name);
        if (words) link.append(element(doc, 'span', { className: 'things-opening', textContent: words }));
        if (Array.isArray(item.tags)) {
          link.railTagResource = { target: { page_id: item.id, topic_id: found.topicId },
            title: this.notebookName(item), tags: item.tags };
          if (item.tags.length) {
            const names = item.tags.map(tag => tag.name);
            const marks = element(doc, 'span', { className: 'rail-notebook-tags' }, ...names.slice(0, 2)
              .map(name => element(doc, 'span', { className: 'rail-notebook-tag', textContent: name })));
            if (names.length > 2) {
              const more = element(doc, 'span', { className: 'rail-notebook-tag-more', textContent: `+${names.length - 2}` });
              more.setAttribute('aria-label', names.slice(2).join(', '));
              marks.append(more);
            }
            link.append(marks);
          }
        }
        return element(doc, 'li', {}, link);
      }));
      if (!more) return list;
      // The rest of the Notebook, a page of it at a time, read again with the rail from then on.
      const button = element(doc, 'button', { type: 'button', className: 'things-more', textContent: 'More pages' });
      button.onclick = () => { this.notebookWant = items.length + NOTEBOOK_PAGE; this.notebookFrom = this.doc.activeElement === button ? items.length : null; this.reload(); };
      return element(doc, 'div', {}, list, button);
    } };
  }
  linkSection(rows, nowMs, reader, href, note = null) {
    if (!rows.length) return null;
    const doc = this.doc;
    const from = row => `${row.message.author_id === reader ? 'you' : this.handles?.displayPerson?.(row.message.author_id) ?? nameForId(row.message.author_id)} · ${shownTime(row.message.sent_ms, nowMs)}`;
    return { sum: String(rows.length), key: JSON.stringify(['link', rows.map(row => [href(row), row.title, from(row)]), note]), node: () => {
      const list = element(doc, 'ul', { className: 'things-list' }, ...rows.slice(0, 12).map(row => {
        const link = element(doc, 'a', { className: 'row', href: href(row), target: '_blank', rel: 'noopener' }, row.title, element(doc, 'span', { className: 'sub', textContent: from(row) }));
        return element(doc, 'li', {}, link);
      }));
      return note ? element(doc, 'div', {}, list, element(doc, 'p', { className: 'things-quiet', textContent: note })) : list;
    } };
  }
  // Skills and tools: each opens its page; one with no live record (a first
  // version that did not ship) is named, with no page to open.
  toolSection(tools) {
    if (!tools.length) return null;
    const doc = this.doc;
    return { sum: String(tools.length), key: JSON.stringify(['tools', tools.map(tool => [tool.tool_id, tool.name, tool.home, tool.live])]), node: () =>
      element(doc, 'ul', { className: 'things-list' }, ...tools.map(tool => element(doc, 'li', {}, tool.live && tool.home ? this.toolLink(tool) : element(doc, 'span', { className: 'row', textContent: tool.name })))) };
  }
  toolLink(tool) {
    const target = { kind: 'tool', id: tool.home, tool: tool.tool_id };
    const link = element(this.doc, 'a', { className: 'row', href: '?' + new URLSearchParams({ workspace: tool.home, tool: tool.tool_id }) }, tool.name);
    link.onclick = event => {
      if (!plainClick(event) || !this.handles) return;
      event.preventDefault();
      if (!this.wide?.matches) this.close(false);
      this.handles.open(target, tool.name, link);
    };
    return link;
  }
  imageSection(images, reader, next = null, filesCount = null) {
    const doc = this.doc, handles = this.handles, { api, bootstrap, inTurn } = handles;
    if (!images.length && filesCount && next !== null) {
      return { sum: '', key: JSON.stringify(['empty-window', next]), node: () => {
        const more = element(doc, 'button', { type: 'button', className: 'things-more knowledge-resource-more',
          textContent: 'Check older messages' });
        more.onclick = () => this.moreKnowledgeFiles(more, next, 0);
        return element(doc, 'div', {}, element(doc, 'p', { className: 'things-quiet', textContent: 'No files found so far.' }), more);
      } };
    }
    if (!images.length && (!filesCount || next === null)) return this.files?.available()
      ? { sum: '', key: filesCount ? 'files-none-knowledge' : 'files-none',
        node: () => element(doc, 'p', { className: 'things-quiet', textContent: filesCount ? 'No files yet' : 'No files yet.' }) }
      : null;
    const markFile = (link, image) => {
      if (bootstrap.actor_kind !== 'human') return link;
      const { attachment, topic_id, file_tag_labels = [] } = image;
      const tags = image.tags ?? file_tag_labels.map(name => ({ name }));
      link.railTagResource = { target: { media_id: attachment.id, topic_id }, title: attachment.name ?? 'Attachment', tags };
      paintRailTileTags(link, tags);
      return link;
    };
    const grid = () => element(doc, 'div', { className: 'things-thumbs' }, ...images.map(image => {
      const attachment = image.attachment;
      if (attachment.content_type === 'application/pdf') {
        const name = attachment.name;
        const link = paintFileTile(doc, element(doc, 'a', {
          href: '?' + new URLSearchParams({ topic: image.topic_id, message: image.source_ref.id }),
        }), { name, kind: this.knowledgeResources ? '' : 'PDF', words: this.knowledgeResources ? name : name.replace(/\.pdf$/i, '') });
        link.dataset.railFile = attachment.id;
        link.railFile = image;
        const current = () => link.isConnected && this.handles === handles &&
          handles.current?.() !== false && handles.readable?.() !== false;
        let last;
        const notice = failure => {
          if (failure) {
            last = lineText([`${name}:`, failure]);
            setWords(this.message, last);
            this.message.hidden = false;
          } else if (last && this.message.textContent === last) this.message.hidden = true;
        };
        wireFileOpen(link, { attachment, source: image.source_ref, topicId: image.topic_id, api,
          instanceId: bootstrap.instance_id, current, notice });
        return markFile(link, image);
      }
      if (image.download) {
        const name = attachment.name ?? 'Attachment';
        const link = paintFileTile(doc, element(doc, 'a', {
          href: routeHref({ kind: 'topic', id: image.topic_id, message: image.source_ref.id }),
        }),
          { name, kind: this.knowledgeResources ? '' : 'FILE' });
        link.dataset.railFile = attachment.id;
        link.railFile = image;
        const current = () => link.isConnected && this.handles === handles &&
          handles.current?.() !== false && handles.readable?.() !== false;
        wireFileOpen(link, { attachment, source: image.source_ref, topicId: image.topic_id, api,
          instanceId: bootstrap.instance_id, current, notice: error => { if (error) this.imageMenus.notice(error.message); } });
        return markFile(link, image);
      }
      const label = `${attachment.name ?? 'Image'}, from ${image.author_id === reader ? 'you' : handles.displayPerson?.(image.author_id) ?? nameForId(image.author_id)}, ${datedTime(image.sent_ms)}`;
      const link = this.placeLink({ kind: 'topic', id: image.topic_id, message: image.source_ref.id }, '');
      link.className = 'thumb'; link.setAttribute('aria-label', label);
      link.dataset.railImage = image.attachment.id; link.railImage = image;
      markFile(link, image);
      bindImageTile(link, image);
      paintThumb(link, `${image.source_ref.id}:${image.attachment.id}`,
        () => inTurn(async () => (await api.media(bootstrap.instance_id, image.attachment, image.source_ref)).blob),
        undefined, { linkModifiers: true, alt: railImageLabel(link.railTagResource) });
      if (this.knowledgeResources) link.append(element(doc, 'span', {
        className: 'file-name', textContent: attachment.name ?? 'Image',
      }));
      return link;
    }));
    const key = JSON.stringify(['img', next, filesCount, images.map(image =>
      [image.source_ref.id, image.attachment.id, image.attachment.sha256, image.tags ?? image.file_tag_labels])]);
    return { sum: `${images.length}${next === null ? '' : '+'}`, key, node: () => {
      const tiles = grid();
      if (next === null) return tiles;
      const more = element(doc, 'button', { type: 'button', className: 'things-more', textContent: 'Show more files' });
      if (filesCount) {
        more.classList.add('knowledge-files-next');
        more.onclick = () => this.moreKnowledgeFiles(more, next, images.length);
        const body = element(doc, 'div', {}, tiles);
        if (!filesCount.exact) body.append(element(doc, 'p', { className: 'things-quiet',
          textContent: 'Older messages may have more files.' }));
        body.append(more);
        return body;
      }
      more.onclick = () => {
        this.filesWant = images.length + 24;
        this.filesFrom = this.doc.activeElement === more ? images.length : null;
        this.reload();
      };
      return element(doc, 'div', {}, tiles, more);
    } };
  }
  // A place inside the outcome: a link that opens it through the page, so
  // writing not yet saved still asks first, and a message in the open topic
  // opens in the Reader.
  placeLink(target, title, ...rest) {
    const link = element(this.doc, 'a', { className: 'row', href: routeHref(target) }, title, ...rest);
    link.onclick = event => {
      if (!plainClick(event) || !this.handles) return;
      event.preventDefault();
      // A press on a topic's unread count opens it at its oldest unread message (item 613).
      const to = target.kind === 'topic' && landsOnUnread(event.target, event) ? { kind: 'topic', id: target.id, at: 'unread' } : target;
      if (!this.wide?.matches) this.close(false);
      this.handles.open(to, title || 'that page', link);
    };
    return link;
  }
}
const denied = error => readFailure(error).kind === 'forbidden';

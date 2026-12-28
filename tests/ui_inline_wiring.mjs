// Exercises actual app/inline-adapter functions below the native browser. Only
// imports and auto-start are replaced; no product function body is copied.
// Node runs each suite in its own process. Share the fixture here and keep
// case registration in the three test files to bound each worker’s heap.
import { listen as documentListen } from '../web/in-place-navigation.mjs';
import registerTest from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { readerArchive } from './fixtures/reader_archive.mjs';
import * as writing from '../web/writing-helpers.mjs';
import { readFailure, checkedView, bindingOf } from '../web/freshness.mjs';
import { currentImages } from '../web/upload-state.mjs';
import { WRITING_FIELDS, noWriting } from '../web/editor.mjs';
import { WritingInput, typingField } from '../web/writing-input.mjs';
import { ReadThrough } from '../web/read-through.mjs';
import { Live, liveOffered, reloader } from '../web/live.mjs';
import { TopicViews } from '../web/topic-views.mjs';
import { replyLine, paintReplyLine } from '../web/replies.mjs';
import { placeNewLine } from '../web/unanswered.mjs';
import { cardClass, paintCardColor, agentColor, defaultColor, messageColor, AGENT_PALETTE } from '../web/author-colors.mjs';
import { AgentColors } from '../web/colors.mjs';
import { openColorPicker } from '../web/color-picker.mjs';
import * as times from '../web/times.mjs';
import { PageReads } from '../web/page-reads.mjs';
import { PageHere } from '../web/page-here.mjs';
import { hasTitle } from '../web/creation.mjs';
import { EditorRegistry } from '../web/app-session.mjs';
import { Reader as RealReader } from '../web/reader.mjs';
import { paintSharedCoverLinks } from '../web/dossier-cover.mjs';
import * as answerFeedbackModule from '../web/answer-feedback.mjs';
import { entries } from '../web/reply-stacks.mjs';
import { SessionRenewal } from '../web/session-renewal.mjs';
import * as apiExports from '../web/api.mjs';
import { showLine, lineText } from '../web/lines.mjs';

// Every shown time is read on one fixed day, noon on Thursday 5 November 2026, wherever and whenever the check runs.
const TODAY = new Date(2026, 10, 5, 12, 0).getTime();
times.clock.now = () => TODAY;
// A message's entry in the list, on its own or in its reply stack (reply-stacks.mjs).
const entryIn = (f, id) => entries(f.get('messages')).find(entry => entry.dataset.id === id);
// A singleton's folder still contains one message. Helpers which inspect
// messages, multi-message stacks and lines read through that wrapper.
const singleEntry = node => node.dataset.single === 'true' ? node.children.find(child => child.dataset.id) : node;
const listed = f => f.get('messages').children.filter(child => child !== f.get('new-message-sheet')).map(singleEntry);
const defer = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
// The page's own scope. Each name app.mjs imports, and each name the modules loaded here import in turn, that the scope does
// not already hold (a fake below, a test's override, or a module imported natively above) comes from its module's own source:
// each module once, its dependencies first, with its imports and exports taken off. A module the page newly imports is wired
// here as the browser wires it, so the app's wiring stays covered without a line added for it.
const IMPORTS = /^import (\{[^}]*\}|\* as [\w$]+) from '\.\/([^']+)';$/gm;
const webSource = file => readFileSync(new URL('../web/' + file, import.meta.url), 'utf8');
const pageSources = new Map(), pageScripts = new Map();

function fixtureSource(file) {
  if (!pageSources.has(file)) {
    const text = webSource(file);
    pageSources.set(file, {
      imports: [...text.matchAll(IMPORTS)],
      body: text.replace(/^import [^;]*;\n/gm, '').replace(/^export (?=(?:const|let|class|(?:async )?function\*?) )/gm, ''),
      exports: [...text.matchAll(/^export (?:const|let|class|function|async function) ([\w$]+)/gm)].map(match => match[1]),
    });
  }
  return pageSources.get(file);
}

function fixtureModule(file, imports, source) {
  const bindings = imports.join('\n');
  let cached = pageScripts.get(file);
  if (cached?.bindings !== bindings) {
    const script = new vm.Script('(() => {\n' + bindings + '\n' + source.body +
      '\nreturn { ' + source.exports.join(', ') + ' }; })()', { filename: file });
    // Keep one compiled binding layout per file. Running it still creates
    // its namespace and mutable module state anew in each fixture context.
    cached = { bindings, script };
    pageScripts.set(file, cached);
  }
  return cached.script;
}

function loadPageScope(context, root) {
  const wanted = new Map(), order = [];
  const overrides = new Set(Object.keys(context));
  context.__pageModules = Object.create(null);
  const want = file => {
    for (const [, clause, from] of fixtureSource(file).imports) {
      const entries = clause.startsWith('* as ') ? [['*', clause.slice(5)]]
        : clause.slice(1, -1).split(',').map(s => s.trim()).filter(Boolean).map(entry => {
          const [name, alias = name] = entry.split(/\s+as\s+/); return [name, alias];
        });
      for (const [name, alias] of entries) {
        if (alias in context) continue;
        if (!wanted.has(from)) { wanted.set(from, new Map()); want(from); order.push(from); }
        wanted.get(from).set(alias, name);
      }
    }
  };
  want(root);
  for (const file of order) {
    const source = fixtureSource(file);
    // ES module imports are lexical bindings. Capture them before app.mjs
    // introduces a same-named local (for example its own paintMarks), so an
    // imported card renderer still calls topic-navigation's paintMarks.
    const imports = source.imports.flatMap(([, clause, from]) => {
      const entries = clause.startsWith('* as ') ? [['*', clause.slice(5)]] : clause.slice(1,-1).split(',').map(s=>s.trim()).filter(Boolean).map(entry=>{const [name,alias=name]=entry.split(/\s+as\s+/);return[name,alias];});
      return entries.map(([name,alias]) => `const ${alias} = ${overrides.has(alias) ? `globalThis[${JSON.stringify(alias)}]` : `globalThis.__pageModules[${JSON.stringify(from)}]${name==='*'?'':`[${JSON.stringify(name)}]`}`};`);
    });
    const namespace = fixtureModule(file, imports, source).runInContext(context);
    context.__pageModules[file] = namespace;
    for (const [alias,name] of wanted.get(file)) context[alias] = name==='*' ? Object.freeze(namespace) : namespace[name];
  }
  // The app itself is evaluated after imports are stripped. Resolve its names
  // last, while dependencies retain their own module-specific lexical values.
  for (const [,clause,from] of fixtureSource(root).imports) {
    const entries=clause.startsWith('* as ')?[['*',clause.slice(5)]]:clause.slice(1,-1).split(',').map(s=>s.trim()).filter(Boolean).map(entry=>{const[name,alias=name]=entry.split(/\s+as\s+/);return[name,alias];});
    for(const[name,alias] of entries)if(!overrides.has(alias))context[alias]=name==='*'?context.__pageModules[from]:context.__pageModules[from][name];
  }
}
function readReceipt({ instance_id, operation_id, kind, args, target }, acknowledged) {
  return { instance_id, operation_id, kind, recorded: true, status: 'committed',
    result: { ...args, topic_id: target.topic_id, acknowledged } };
}
const fixtureResources = new AsyncLocalStorage();

function test(name, run) {
  return registerTest(name, withFixtureResources(run));
}

function withFixtureResources(run) {
  return async t => {
    const cleanups = [];
    try {
      return await fixtureResources.run(cleanups, () => run(t));
    } finally {
      // Tests that hold a reply or read release it in their own after hook.
      // Register the fixture shutdown after those hooks have been registered.
      t.after(() => {
        while (cleanups.length) cleanups.pop()();
      });
    }
  };
}

// The test runner can retain a finished after hook. Drop the callback and
// its fixture as soon as the hook runs, including when it fails.
function afterFixture(t, release) {
  t.after(() => {
    const run = release;
    release = null;
    return run();
  });
}

function fixtureTasks() {
  const scheduled = new Set(), listeners = [];
  let closed = false;
  const cancel = id => { scheduled.delete(id); clearImmediate(id); };
  return {
    schedule(callback, ...args) {
      if (closed) return;
      const id = setImmediate(() => {
        scheduled.delete(id);
        callback(...args);
      });
      scheduled.add(id);
      return id;
    },
    cancel,
    listen(target, name, callback, options) {
      if (closed) return;
      documentListen(target, name, callback, options);
      listeners.push([target, name, callback, typeof options === 'boolean' ? options : Boolean(options?.capture)]);
    },
    close() {
      closed = true;
      for (const id of scheduled) cancel(id);
      for (const [target, name, callback, capture] of listeners) {
        EventTarget.prototype.removeEventListener.call(target, name, callback, { capture });
      }
      listeners.length = 0;
    },
  };
}

let appScript;
function loadFixtureApp(context) {
  if (!appScript) {
    let source = webSource('app.mjs').replace(/^import [^;]*;\n/gm, '');
    assert.equal(source.match(/^begin\(\);$/gm)?.length, 1);
    source = source.replace(/^begin\(\);$/m, '');
    appScript = new vm.Script(source + `\nglobalThis.wiring = { initialize, begin, toggleMark, readPage, sourceAttachments, initializeInlineComposer, openSource, present, retrySource, checkAvailability, checkInlineAvailability, changed, paintViews, showVersions, discover, openSent, offerAuthor, run, updateStatus, readerDossierName, enableFreshness, loadOlderMessages, pickColor, runTopicMenuAction,
    inject(value) { ({api,bootstrap,registry,reader,inline,topic,views,freshness}=value); marks = value.marks ?? marks; if ('outcomeMembers' in value) outcomeMembers = value.outcomeMembers; if ('topicUnavailable' in value) topicUnavailable = value.topicUnavailable; if ('stackFeed' in value) stackFeed = value.stackFeed; if ('here' in value) here = value.here; },
    useLive(value) { live = value; },
    inline(callbacks, options) { return new InlineComposer(callbacks, options); },
    get() { return {registry,inline,freshness,candidates,attention,outcomeRail,topicRail,outcomeScope,marks,commitReload,topicNavigation}; } };`, { filename: "app.mjs" });
  }
  appScript.runInContext(context);
}

// overrides: names the app imports, replaced in its scope for one test.
function fixture(href = 'https://fixture/?topic=t1', overrides = {}) {
  const elements = new Map(), events = [], calls = [], paints = [], observers = [], days = [];
  const tasks = fixtureTasks();
  fixtureResources.getStore().push(() => {
    tasks.close();
    for (const observer of observers) observer.disconnect();
    elements.clear();
    for (const log of [events, calls, paints, observers, days]) log.length = 0;
  });
  class Element {
    constructor(id = '') { this.id = id; this.children = []; this.dataset = {}; this.hidden = false; this.disabled = false; this.value = ''; this.textContent = ''; this.handlers = {}; this.isConnected = true;
      this.style = {
        setProperty(name, value) { this[name] = String(value); },
        removeProperty(name) { const previous = this[name] ?? ''; delete this[name]; return previous; },
      }; this.scrollTop = 0; this.scrollHeight = 600; this.clientHeight = 600; }
    addEventListener(name, fn) { this.handlers[name] = fn; }
    // The real selection-quote owner clones the Reader's pill. Clone its
    // content and reflected attributes, without copying event listeners.
    cloneNode(deep = false) {
      const clone = new Element(this.id);
      for (const name of ['tagName', 'namespaceURI', 'className', 'textContent', 'title', 'type', 'hidden', 'disabled', 'value']) {
        if (name in this) clone[name] = this[name];
      }
      clone.dataset = { ...this.dataset }; clone.style = { ...this.style };
      if (deep) clone.append(...this.children.map(child => child instanceof Element ? child.cloneNode(true)
        : typeof child === 'object' ? { data: child.data, textContent: child.textContent, children: [] } : child));
      return clone;
    }
    get classList() {
      const names = () => String(this.className ?? '').split(' ').filter(Boolean), set = list => { this.className = list.join(' '); };
      return { add: name => { if (!names().includes(name)) set([...names(), name]); }, remove: name => set(names().filter(n => n !== name)),
        contains: name => names().includes(name), toggle: (name, on = !names().includes(name)) => { set(on ? [...names().filter(n => n !== name), name] : names().filter(n => n !== name)); return on; } };
    }
    append(...items) { for (const item of items) { if (typeof item === 'object') { item.remove?.(); item.parent = this; } this.children.push(item); } }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    prepend(...items) { for (const item of items) item.remove(); this.children.unshift(...items); for (const item of items) item.parent = this; }
    after(...items) { const host = this.parent; if (!host) return; for (const item of items) item.remove(); host.children.splice(host.children.indexOf(this) + 1, 0, ...items); for (const item of items) item.parent = host; }
    get parentNode() { return this.parent ?? null; }
    // An element the page names by id sits in the page (the saving sign's words, the instance's label), unless it was placed.
    get parentElement() { return this.parent ?? (this.id && this.id !== 'body' ? document.body : null); }
    get ownerDocument() { return this.owner ?? document; }
    set ownerDocument(value) { this.owner = value; }
    get firstElementChild() { return this.children[0]; }
    get firstChild() { return this.children[0] ?? null; }
    // What a panel's in-place repaint (web/repaint.mjs) walks; this fixture keeps no attribute list to carry.
    get nodeType() { return 1; }
    get childNodes() { return this.children; }
    get lastChild() { return this.children[this.children.length - 1] ?? null; }
    get lastElementChild() { return this.children[this.children.length - 1] ?? null; }
    getAttributeNames() { return []; }
    hasAttribute(name) { return name in this; }
    toggleAttribute(name, force = !this.hasAttribute(name)) { if (force) this.setAttribute(name, ''); else this.removeAttribute(name); return force; }
    // Tags, data attributes and :scope chains find descendants. Named page
    // elements keep the fixture's existing id lookup.
    querySelector(selector) {
      if (selector.startsWith(':scope') || selector.startsWith('[data-')) return this.querySelectorAll(selector)[0] ?? null;
      // 151's star painter finds its nested words in this link; an absent
      // descendant must not fabricate a document-level fixture element.
      if (selector === '.ol-dossier-words') {
        for (const child of this.children) {
          if (child.classList?.contains('ol-dossier-words')) return child;
          const inner = child.querySelector?.(selector); if (inner) return inner;
        }
        return null;
      }
      if (!/^[a-z][a-z0-9]*$/.test(selector)) return get(selector.slice(1));
      for (const child of this.children) { if (child.tagName?.toLowerCase() === selector) return child; const inner = child.querySelector?.(selector); if (inner) return inner; }
      return null;
    }
    // The rail's sideways strips are a phone layout this fixture does not draw.
    querySelectorAll(selector = '') {
      if (selector.startsWith('[data-')) {
        const found = [], walk = host => { for (const child of host.children) if (child instanceof Element) { if (isStep(child, selector)) found.push(child); walk(child); } };
        walk(this); return found;
      }
      // A list's entries, read as the reply stacks read them (':scope > [data-id], :scope > .reply-stack > [data-id]', reply-stacks.mjs), in the page's order.
      if (selector.startsWith(':scope')) {
        const chains = selector.split(',').map(chain => chain.split('>').slice(1).map(step => step.trim()));
        const found = [], walk = host => { for (const child of host.children) if (child instanceof Element) { if (chains.some(chain => inChain(child, chain, this))) found.push(child); walk(child); } };
        walk(this); return found;
      }
      return selector.includes('#topics') ? [] : [...elements.values()].filter(el => el.id?.startsWith('inline-') && el.id !== 'inline-composer');
    }
    setAttribute(name, value) { this[name] = value; }
    removeAttribute(name) { delete this[name]; }
    getAttribute(name) { return this[name] ?? null; }
    insertBefore(child, before) { child.remove(); const index = before ? this.children.indexOf(before) : this.children.length; this.children.splice(index, 0, child); child.parent = this; }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
    focus() { document.activeElement = this; }
    scrollIntoView() {}
    scrollBy(options) { this.scrollTop += options.top; events.push(['scroll', this.id, options]); }
    contains(node) { for (let at = node; at; at = at.parent) if (at === this) return true; return false; }
    compareDocumentPosition(other) {
      if (other === this) return 0;
      let root = this; while (root.parent) root = root.parent;
      const order = [], walk = node => { order.push(node); for (const child of node.children ?? []) walk(child); }; walk(root);
      const at = order.indexOf(other); return at < 0 ? 1 : at > order.indexOf(this) ? 4 : 2;
    }
    closest(selector) { for (let at = this; at; at = at.parent) if (selector.startsWith('.') && isStep(at, selector)) return at; return null; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(x => x !== this); }
    // Where it is on screen: wholly in view, unless a check places it (box).
    getBoundingClientRect() {
      const box = this.box ?? { top: 80, bottom: 120, height: 40, left: 0, right: 300, width: 300 };
      let offset = context.window.scrollY ?? 0;
      for (let at = this.parentElement; at; at = at.parentElement) offset += at.scrollTop;
      return { ...box, top: box.top - offset, bottom: box.bottom - offset };
    }
    // Shown unless it or what holds it is hidden.
    getClientRects() { for (let at = this; at; at = at.parent) if (at.hidden) return []; return [this.getBoundingClientRect()]; }
    replaceWith(next) { if (this.parent) { this.parent.insertBefore(next, this); this.remove(); } }
  }
  const get = id => { if (!elements.has(id)) elements.set(id, new Element(id)); return elements.get(id); };
  // One step of a selector: a tag or classes, optionally with a data
  // attribute's presence or exact quoted/bare value.
  const isStep = (el, step) => {
    const data = step.match(/\[data-([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\]$/);
    if (data) {
      const actual = el.dataset[data[1].replace(/-(.)/g, (_, c) => c.toUpperCase())], expected = data[2] ?? data[3] ?? data[4];
      if (actual === undefined || (expected !== undefined && String(actual) !== expected)) return false;
      step = step.slice(0, -data[0].length);
    }
    const [tag, ...classes] = step.split('.'), names = String(el.className ?? '').split(' ');
    return (tag === '' || el.tagName === tag.toUpperCase()) && classes.every(name => names.includes(name));
  };
  // Whether el is reached from root through these child steps.
  const inChain = (el, chain, root) => { let at = el; for (let i = chain.length - 1; i >= 0; i--, at = at.parent) if (!at || !isStep(at, chain[i])) return false; return at === root; };
  const document = Object.defineProperties(new EventTarget(), Object.getOwnPropertyDescriptors({
    body: get('body'), documentElement: get('html'), activeElement: null, visibilityState: 'visible', focused: true, hasFocus() { return this.focused; }, getElementById: get,
    createElement: tag => Object.assign(new Element(), { tagName: String(tag).toUpperCase() }),
    // The bars' glyphs (glyphs.mjs) are svg elements.
    createElementNS: (ns, tag) => Object.assign(new Element(), { tagName: String(tag), namespaceURI: ns }), createTextNode: data => ({ nodeType: 3, data, textContent: data, children: [] }), querySelectorAll: s => {
      if (s === '[data-unreached]') return [...elements.values()].filter(el => 'unreached' in el.dataset);
      if (s === '[data-answer-feedback]') return [...new Set([...elements.values()].flatMap(el => el.querySelectorAll(s)))];
      return [];
    }, querySelector: s => {
      if (s === 'dialog:modal') return null;
      return s.startsWith('meta') ? { content: 'fixture-session' } : get(s.slice(1));
    },
    addEventListener(name, fn, options) { events.push(['document-handler', name, fn, options]); },
    removeEventListener(name, fn) { const at = events.findIndex(([kind, n, f]) => kind === 'document-handler' && n === name && f === fn); if (at >= 0) events.splice(at, 1); },
    // The page's window, as a test may replace it, with the size watch the message bar keeps (message-menu.mjs).
    get defaultView() { return { navigator: { platform: 'MacIntel' }, ResizeObserver: class { observe() {} disconnect() {} }, MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } }, ...context.window }; }
  }));
  // Mount the actual Settings initializer against the parts of index.html
  // it binds at startup. This fixture's default selector list is the inline
  // composer, whose buttons must stay outside the dialog.
  const initial = document.createElement('span');
  initial.className = 'person-initial';
  get('settings-open').append(initial);
  const settings = get('settings-dialog');
  const appearance = document.createElement('button');
  appearance.dataset.section = 'Appearance';
  settings.append(document.createElement('input'), appearance, get('health-link'), get('notify'));
  get('notify').previousElementSibling = document.createElement('b');
  settings.querySelectorAll = selector => selector === '[data-section]' ? [appearance] : [];
  const phoneForYou = get('phone-for-you');
  phoneForYou.hidden = true;
  phoneForYou.append(...Array.from({ length: 3 }, () => document.createElement('span')));
  // Both the Dossiers action and the outcome pencil borrow drawings from
  // the shared new-message button in index.html.
  for (const drawing of ['pencilGlyph', 'folderPlusGlyph']) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.dataset[drawing] = '';
    get('new-message').append(svg);
  }
  get('reader-aside').append(readerArchive(document));
  // The Reader menu reuses the two navigation buttons from the header.
  get('reader-stepping').append(
    Object.assign(get('next-message'), { 'aria-label': 'Previous message (above)', textContent: '↑' }),
    Object.assign(get('previous-message'), { 'aria-label': 'Next message (below)', textContent: '↓' }));
  const bootstrap = { instance_id: 'fixture', actor: 'fixture-person', actor_kind: 'human', authority: { id: 'a', epoch: 'e' } };
  const topic = { id: 't1', title: 'Fixture', workspace_id: 'w1' };
  const api = { bootstrap: async () => bootstrap, view: async (name, args) => {
    calls.push({ name, args });
    if (name === 'unfollowed_outcomes') return { instance_id: 'fixture', outcomes: [], stand_ins: {}, unfollow_revision: 0 };
    if (name === 'topic') return { instance_id: 'fixture', topic, participants: [],
      summary: { topic_id: topic.id, latest_message_id: [...views.messages.values()].at(-1)?.id ?? null } };
    if (name === 'topic_dossiers') return { instance_id: 'fixture', topic_id: args.topic_id, items: [],
      dossiers: [], next_cursor: null, newest_seq: views.newest, commit_seq: 1,
      relevant_versions: { topic: 1 }, counts: { open: 0, archived: 0 } };
    if (name === 'workspace') return { instance_id: 'fixture', workspace: { title: 'Workspace' } };
    if (name === 'workspace_counts') return { instance_id: 'fixture', items: args.workspace_ids.map(id => ({ id, unread: 0, addressed: 0, build: { unread: 0, addressed: 0 }, cover_waiting: 0, light: null })) };
    if (name === 'marks') return { instance_id: 'fixture', topic_id: args.topic_id, items: [], next_cursor: null };
    if (name === 'colors') return { instance_id: 'fixture', palette: [...AGENT_PALETTE], items: [], next_cursor: null };
    if (name === 'source' && args.source_ref?.kind === 'message' && views.messages.has(args.source_ref.id)) {
      return { instance_id: 'fixture', source_ref: args.source_ref, topic_id: topic.id, attachments: [], ...views.messages.get(args.source_ref.id) };
    }
    // An outcome to keep with no target and no checks yet, as Core answers for one (docs/targets.md).
    if (name === 'outcome_checks') return { instance_id: 'fixture', workspace_id: args.workspace_id, workspace_title: 'Workspace', owner: 'owner', coordinator: 'agent-a',
      you_own: false, you_steer: false, target: null, kind: { kind: 'keep', started_by: 'owner', started_ms: null, you_change: false }, word: null, failing_check: null,
      reached: null, reach: null, rounds: 'runs', counts: { passing: 0, failing: 0, measured: 0, holding: 0, not_run: 0, waiting: 0, total: 0 }, groups: [], loop: null,
      problems: null, releases: [], relevant_versions: { checks: 0, workspace: 1 } };
    // An outcome that homes and uses no skill or tool, as Core answers for one (docs/skills-and-tools.md).
    if (name === 'tools') return { instance_id: 'fixture', workspace_id: args.workspace_id, own: [], used: [], offer: [], reader_may_use: false };
    if (name === 'dossier_tag_names') return { instance_id: 'fixture', workspace_id: args.workspace_id, items: [], next_cursor: null };
    return { instance_id: 'fixture', items: [], next_cursor: null };
  }, command: async envelope => {
    calls.push({ kind: envelope.kind, envelope });
    if (envelope.kind === 'topic.read_through') return readReceipt(envelope, 0);
    return { recorded: true };
  } };
  const editor = { key: 'inline', dirty: true, submissions: [], draft: { body: 'kept', addressees: [], attachments: [], caret: { start: 0, end: 0 } }, context: { kind: 'reply', topicId: 't1', sourceRef: { kind: 'topic', id: 't1' } } };
  const p = { surface: 'inline', initialized: true, topic, mode: 'reply', editors: { reply: editor } };
  const uploads = { current: () => [], running: new Map(), status: () => 'Ready' };
  const registry = { cards: new Map(), serverSaves: new Map(), inline: p, current: null, sessions: new Map([[editor.key, { editor, underWay: () => false }]]), disposed: false,
    useJournal: EditorRegistry.prototype.useJournal,
    get interactive() { return this.current ?? this.inline; },
    isCurrent(p) { return !!p && this.interactive === p; }, isSourceCurrent(p) { return !!p && this.current?.source === p.source; },
    cancelSave(e) { events.push(['cancel', e.key]); }, schedule(e) { events.push(['schedule', e.key]); }, resumeHeld() { events.push(['resume-held']); return Promise.resolve(); },
    // The registry's own answers to when the writing was saved and which topic version its sends reached.
    savedTimes: new Map(), savedTime: EditorRegistry.prototype.savedTime, localTopicVersion: EditorRegistry.prototype.localTopicVersion,
    validateState(state, ref, topicId) { assert.equal(state.source_ref.id, ref.id); assert.equal(state.destination.topic_id, topicId); },
    pending() { return { items: [], next_cursor: null }; }, cancelOpen() { return false; },
    recoveryCandidates: async () => ({ items: [], nextCursor: null }), neighbors: async () => null,
    doubt(editor, options) { return EditorRegistry.prototype.doubt.call({ pages: { get: () => this.pending(editor) }, sessions: this.sessions }, editor, options); },
    sessionFor() { return { uploads }; }, status() { return 'Saved'; }, saveSign() { return { state: 'saved', text: 'Saved' }; },
    cleanup: { foregroundListeners: new Set(), resumeListeners: new Set(), foreground() { return { read: action => action({}), release() { events.push(['release']); } }; },
      list: action => action({ readClass: 'foreground' }), reconnected() { events.push(['cleanup-reconnect']); } },
    runtime: { current: bootstrap.authority },
  };
  const reader = { keepReplyVisible: RealReader.prototype.keepReplyVisible, narrow: { addEventListener() {} }, layoutChoice: null, notice: what => { showLine(get('reader-notice'), what); events.push(['reader-notice', lineText(what)]); }, paintOffer() {}, paintStatus() {}, hideUnavailableSource() {}, drawSource() {}, drawAttachments() {}, paintOrigin: source => events.push(['origin', source]), paintTitle: source => events.push(['title', source.title]) };
  const views = { scope: {}, messages: new Map(), retain() {}, messagesPage() { paints.push('messages'); }, memoryPage() { paints.push('memory'); }, readUnread: async () => true, readState: async () => true, placeAfresh() {}, sighted() {}, opened() {}, refreshKeys: () => [], refresh: async () => {}, keys: () => [], runOf: () => 1, showAlone: () => false, aloneItem: () => null };
  Object.assign(views, { instanceId: bootstrap.instance_id, topicId: topic.id, starRoots: new Set(), starSerial: 0,
    resetStars: TopicViews.prototype.resetStars, readStarred: TopicViews.prototype.readStarred, paint() {}, invalidate() {},
    reader: bootstrap.actor, dossierSeen: new Map(), dossierSightings: new Map(),
    dossierRead: TopicViews.prototype.dossierRead, dossierReading: TopicViews.prototype.dossierReading,
    confirmDossierReading: TopicViews.prototype.confirmDossierReading, unreadForDossier: TopicViews.prototype.unreadForDossier,
    settleDossierMessage: TopicViews.prototype.settleDossierMessage, learnDossierReply: TopicViews.prototype.learnDossierReply });
  const fresh = { enabled: true, invalidate: (...args) => events.push(['invalidate', ...args]), request: async () => events.push(['request']), setVisible: () => events.push(['freshness-enabled']), schedule() {}, restartLag() {} };
  class IntersectionObserver {
    constructor(callback, options) { this.callback = callback; this.options = options; this.targets = []; observers.push(this); }
    observe(target) { this.targets.push(target); }
    unobserve(target) { this.targets = this.targets.filter(each => each !== target); }
    disconnect() { this.targets.length = 0; }
  }
  const scope = { partner: null, ...apiExports, ...writing, ...times, ...answerFeedbackModule, paintSharedCoverLinks, SessionRenewal, showLine, lineText, watchDays: options => { days.push(options); return () => {}; }, replyLine, paintReplyLine, placeNewLine, cardClass, paintCardColor, agentColor, defaultColor, messageColor, AgentColors, openColorPicker, PageReads, PageHere, WritingInput, typingField, ReadThrough, Live, liveOffered, reloader, hasTitle, IntersectionObserver, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } }, innerHeight: 600, innerWidth: 1000, Node: { DOCUMENT_POSITION_FOLLOWING: 4, TEXT_NODE: 3 }, requestAnimationFrame: callback => tasks.schedule(callback), cancelAnimationFrame: tasks.cancel, crypto, setImmediate: tasks.schedule, queueMicrotask, readFailure, checkedView, bindingOf, currentImages, WRITING_FIELDS, noWriting, document, URL, URLSearchParams, TextEncoder, structuredClone, console,
    headerNote: get('phone-note'),
    performance,
    // The window's own location and history are the page's, as in a browser (the shell reads them there).
    window: { innerHeight: 600, scrollY: 0,
      getComputedStyle: el => ({ overflowY: 'visible', position: 'static', scrollPaddingTop: '0px', scrollPaddingBottom: '0px', ...el.style, getPropertyValue: () => '' }),
      scrollBy(options) { scope.window.scrollY += options.top; events.push(['scroll', 'window', options]); },
      addEventListener(name,fn) { events.push(['window-handler',name,fn]); }, matchMedia: () => ({ matches: false, addEventListener() {} }), get location() { return scope.location; }, get history() { return scope.history; } }, location: { href,assign:url=>events.push(['navigate',url]),reload:()=>events.push(['reload']) },
    // A page that loads another asks Theseus nothing more until it stays (api.mjs depart, stay); here each fixture's page says
    // so in its events, and the module every fixture shares goes on answering.
    depart: () => events.push(['depart']), stay: () => events.push(['stay']),
    Api: class { constructor() { return api; } }, openJournal: async () => { events.push(['journal']); return {}; },
    EditorRegistry: class { constructor(options) { events.push(['registry']); registry.options = options; return registry; } },
    Reader: class { constructor(callbacks) { reader.callbacks = callbacks; return reader; } },
    TopicViews: class { constructor({ paint, invalidate }) {
      Object.assign(views, { paint, invalidate, rememberParentWithdrawal: id => events.push(['parent-withdrawal', id]) });
      return views;
    } }, Freshness: class { constructor(options) { fresh.options = options; return fresh; } },
    initialViews: async () => ({}), actorBaseline: async () => null, readableUploads() {}, uploadWork() {}, recoveryReadOnly: () => false, refusedCopyAtDraft() {}, refusedAtDraft() {}, PRIOR_PUBLICATION_NOTICE: '',
    openIntentJournal: async () => { events.push(['intent-journal']); throw Error('No browser intent storage in this fixture'); },
    openOpeningStore: async () => { events.push(['opening-store']); return { close() {} }; },
    OpeningDraft: class { constructor(o) { events.push(['opening-draft', { workspace: o.workspace, opening: o.opening, topic: o.topic }]); this.editable = false; }
      load() { events.push(['opening-load']); return Promise.resolve('editing'); } loadSource() { return Promise.resolve(); } leave() {} follow() { events.push(['opening-follow']); return Promise.resolve(true); } cancelSave() {} },
    OpeningView: class { constructor() { this.title = { focus() {} }; } run(action) { return Promise.resolve().then(action); } loadMembers() { return Promise.resolve(); } },
    UnfinishedOpenings: class { constructor(o) { events.push(['unfinished', o.workspace]); this.o = o; } load() { return this.o.read({ workspace_id: this.o.workspace, limit: 20 }); } } };
  // This fixture models the feed painters. Native layout and the active
  // scroll port are exercised by arrival_anchor_932_native.
  const interactionLayout = {
    trackInteractionLayout: () => ({ rebase() {}, settle() {}, stop() {} }),
    observeFlowChildren: () => () => {},
  };
  // Every fixture shares the one api.mjs loaded by this file. Its module-level listener sets (heard,
  // observeProblems) would otherwise keep each fixture's context alive to the end of the file.
  let apiStops = [];
  for (const name of ['heard', 'observeProblems']) {
    scope[name] = listener => {
      // Deferred work can try to subscribe after this page has closed.
      if (!apiStops) return () => {};
      const stop = apiExports[name](listener);
      apiStops.push(stop);
      return stop;
    };
  }
  fixtureResources.getStore().push(() => {
    const stops = apiStops;
    apiStops = null;
    for (const stop of stops) stop();
  });
  const context = vm.createContext(Object.assign(scope, interactionLayout, { AbortController, listen: tasks.listen, setTimeout: () => 0, clearTimeout: () => {} }, overrides));
  loadPageScope(context, 'app.mjs');
  loadFixtureApp(context);
  const inline = context.wiring.inline({ admits: p => registry.isCurrent(p), status: () => 'Saved', uploads: () => uploads,
    edit: editor => events.push(['inline-edit',editor.key]),
    needsReview: () => false, renderPending: (host, e) => { if (e.submissions.length) host.replaceChildren(new Element('inline-review')); } });
  // Initialize the real adapter; empty upload list is a deliberate fixture.
  inline.show(p);
  context.wiring.inject({ api, bootstrap, registry, reader, inline, topic, views, freshness: fresh,
    marks: new context.Marks({ api, instanceId: 'fixture', authority: () => bootstrap.authority, doc: null, win: null }) });
  const state = (ref = editor.context.sourceRef) => ({ instance_id: 'fixture', source_ref: ref, destination: { topic_id: 't1' }, source_available: true, destination_available: true });
  return { ...context.wiring, runObservation: source => vm.runInContext(source, context), makeInline:context.wiring.inline, owners: context.wiring.get, registry, reader, inline, topic, editor, p, api, fresh, get, events, calls, paints, state, bootstrap, views, document, observers, days };
}

// Outcome cards are a projection of the shell's real outline owner. Mount
// that owner beside the actual app initializer for the checks which follow
// its reads; the generic inline fixture otherwise mounts no shell rail.
function mountOutcomeOutline(f) {
  f.get('topic-navigation').append(f.get('topics'), f.get('topics-status'), f.get('retry-topics'));
  return f.runObservation(`(() => {
    const outline = new OutlineRail({ host: document.getElementById('outline'),
      read: (name, args, readClass) => shell.view(name, args, readClass),
      open: (target, title) => shell.open(target, title) });
    shell.follow(outline);
    return outline;
  })()`);
}
const outcomeCards = f => walk(f.get('topic-navigation')).filter(node => node.classList?.contains('outcome-topic-card'));
const outcomeCardTitles = f => outcomeCards(f).map(card => card.children[0].textContent);

// A commit from the live feed, and everything the page reads after it.
const commit = async (live, seq) => { live.emit({ kind: 'commit', seq }); await drain(); };
const settle = () => new Promise(resolve => setImmediate(resolve));

// The pickers: who may change a topic's participants or an outcome's team gets
// a field fed by the directory, and the composer offers who can be sent to.
const walk = node => (node.children ?? []).filter(child => child && typeof child === 'object').flatMap(child => [child, ...walk(child)]);
// A small stand-in for Core: participation.set and workspace.member_set check
// the revision as Core does, topic.update each field it is fenced on; each
// applies the change and advances the version. A topic.update answers with the
// topic as it now stands, as Core does.
const pickerApi = (f, { topic = {}, workspace = {} } = {}) => {
  const state = f.pickers = {
    topic: { ...f.topic, version: 3, owner_id: 'fixture-person', creator_id: 'other', ...topic },
    workspace: { id: 'w1', title: 'Outcome', owner_id: 'fixture-person', version: 5, ...workspace },
    participants: [{ actor_id: 'fixture-person', kind: 'human', enabled: true }, { actor_id: 'fable', kind: 'agent', name: 'fable', enabled: true }],
    members: [{ actor_id: 'fixture-person', kind: 'human', name: 'Fixture', enabled: true }, { actor_id: 'ally', kind: 'agent', name: 'Ally', enabled: true }],
    actors: [{ id: 'tony', kind: 'human', name: 'Tony' }], membersRefused: false,
  };
  f.api.view = async (name, args) => {
    f.calls.push({ name, args });
    if (name === 'topic') return { instance_id: 'fixture', topic: { ...state.topic }, participants: state.participants.map(row => ({ ...row })) };
    if (name === 'workspace') return { instance_id: 'fixture', workspace: { ...state.workspace } };
    if (name === 'workspace_members') return state.membersRefused ? { error: { code: 'DATABASE_BUSY', message: 'Busy' } }
      : { instance_id: 'fixture', items: state.members.map(row => ({ ...row })), next_cursor: null };
    if (name === 'actors') return { instance_id: 'fixture', items: state.actors.map(row => ({ ...row })), next_cursor: null };
    return { instance_id: 'fixture', items: [], next_cursor: null };
  };
  f.api.command = async envelope => {
    f.calls.push({ kind: envelope.kind, envelope });
    const [record, field, list] = envelope.kind === 'participation.set' ? [state.topic, 'topic_revision', 'participants']
      : envelope.kind === 'topic.update' ? [state.topic, 'topic_revision', null] : [state.workspace, 'workspace_revision', 'members'];
    const held = { title: record.title, archived: record.archived ?? false, state: record.state ?? 'active', note: record.state_note ?? '', waiting_on: record.waiting_on ?? [] };
    const fenced = envelope.kind === 'topic.update' ? Object.entries(envelope.expected.topic_fields).every(([name, seen]) => JSON.stringify(seen) === JSON.stringify(held[name]))
      : envelope.expected[field] === record.version;
    if (!fenced)
      return { status: 'rejected', error: { code: 'REVISION_CONFLICT', message: 'Writing changed; preserve this attempt and reconcile', current_versions: { [field]: record.version } } };
    if (envelope.kind === 'topic.update') {
      const { title = record.title, archived = record.archived ?? false, state: said = record.state ?? 'active', waiting_on = [] } = envelope.args;
      const note = envelope.args.note ?? (said === record.state || envelope.args.keep_note ? record.state_note ?? '' : '');
      // A word on where it stands is said by someone, no longer by a message's reopen.
      const reopen = ['state', 'note', 'waiting_on'].some(name => name in envelope.args) ? null : record.state_message_id ?? null;
      Object.assign(record, { title, archived, state: said, state_note: note, waiting_on, state_by: 'fixture-person', state_ms: null, state_message_id: reopen, version: record.version + 1 });
      return { status: 'committed', result: { topic_id: record.id, version: record.version, title, archived, state: said, note, waiting_on, state_by: 'fixture-person', state_ms: null,
        state_message_id: reopen } };
    }
    const { actor_id, present } = envelope.args;
    state[list] = state[list].filter(row => row.actor_id !== actor_id).concat(present ? [{ actor_id, kind: 'human', enabled: true }] : []);
    record.version += 1;
    return { status: 'committed', result: { version: record.version } };
  };
};
// Return in the composer's small field names someone else.
const nameIn = (f, id, name) => { f.get(id).value = name; f.get(id).handlers.keydown({ key: 'Enter', isComposing: false, repeat: false, preventDefault() {}, stopPropagation() {} }); };
const focusIn = (f, list) => { for (const [, name, fn] of f.events) if (name === 'focusin') fn({ target: { getAttribute: key => key === 'list' ? list : null } }); };
const drain = async () => { for (let n = 0; n < 6; n++) await new Promise(setImmediate); };

// Show the page's own inline composer on the fixture's topic writing.
const showComposer = f => {
  f.editor.edit = patch => Object.assign(f.editor.draft, patch);
  f.owners().inline.show(f.p);
};

function fixtureActorNames(f, people) {
  const view = f.api.view;
  f.api.view = async (name, args, options) => name === 'actors'
    ? { instance_id: 'fixture', items: people.map(([id, kind]) => ({ id, kind, name: id })), next_cursor: null }
    : view(name, args, options);
}

// Lists that follow commits: the stream announces a commit, and each list the
// page shows is read again after it.
const stream = () => ({ listeners: [], listen(fn) { this.listeners.push(fn); return () => {}; }, emit(event) { for (const fn of [...this.listeners]) fn(event); } });
function pressFileTile(control) {
  return control.onclick({ preventDefault() {}, stopPropagation() {} });
}

export {
  TODAY, afterFixture, commit, defer, drain, entryIn, fixture, fixtureActorNames, focusIn, listed,
  mountOutcomeOutline, nameIn, outcomeCardTitles, outcomeCards, pickerApi, pressFileTile, readReceipt,
  settle, showComposer, singleEntry, stream, test, walk, webSource, withFixtureResources,
};

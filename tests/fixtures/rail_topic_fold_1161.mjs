// Modeled geometry/event adapter only. Constructors do no Core/HTTP/browser
// work and import no test bodies. Pixel layout and native input stay separate.
import { Element, matches } from './mini_dom.mjs';
import { withReaderArchive } from './reader_archive.mjs';
import { TopicRail, TopicPages } from '../../web/topic-navigation.mjs';
import { OutlineRail } from '../../web/outline-rail.mjs';
import { book } from '../../web/outline-order.mjs';

class Row extends Element {
  constructor(tag, doc) {
    super(tag, doc); this.height = 44; this.listenerMap = new Map();
    const values = new Map(); this.style = { setProperty: (k,v) => values.set(k,v), getPropertyValue: k => values.get(k) ?? '' };
  }
  get href() { return this.getAttribute('href') ?? ''; }
  set href(value) { this.setAttribute('href', value); }
  addEventListener(type, listener) {
    const list = this.listenerMap.get(type) ?? [];
    if (!list.includes(listener)) list.push(listener);
    this.listenerMap.set(type, list);
    this.listeners[type] = list[0];
  }
  removeEventListener(type, listener) {
    const list = (this.listenerMap.get(type) ?? []).filter(fn => fn !== listener);
    if (list.length) { this.listenerMap.set(type, list); this.listeners[type] = list[0]; }
    else { this.listenerMap.delete(type); delete this.listeners[type]; }
  }
  dispatch(type, event) { for (const fn of [...(this.listenerMap.get(type) ?? [])]) fn(event); }
  get ownerDocument() { return this.document; }
  get parentElement() { return this.parent; }
  get firstChild() { return this.children[0] ?? null; }
  get nextElementSibling() { return this.parent?.children[this.parent.children.indexOf(this)+1] ?? null; }
  get textContent() { return (this.words ?? '') + this.children.map(c => typeof c === 'string' ? c : c.textContent).join(''); }
  set textContent(value) { if (this.children) this.replaceChildren(); this.words = String(value); }
  hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
  matches(selector) { return matches(this, selector); }
  cloneNode(deep) {
    const copy = this.document.createElement(this.tag);
    Object.assign(copy, {className:this.className,attributes:{...this.attributes},dataset:{...this.dataset},words:this.words});
    if (deep) copy.append(...this.children.map(node => typeof node === 'string' ? node : node.cloneNode(true)));
    return copy;
  }
  contains(node) { return node === this || [...this.descendants()].includes(node); }
  after(...nodes) { for (const node of nodes) this.parent.insertBefore(node, this.nextElementSibling); }
  getClientRects() { return this.hidden ? [] : [{}]; }
  get scrollHeight() { return this.children.reduce((n,child) => n + (child.hidden ? 0 : child.height), 0); }
  getBoundingClientRect() {
    const siblings = this.parent?.children ?? [], top = siblings.slice(0,siblings.indexOf(this)).reduce((n,node) => n + (node.hidden ? 0 : node.height), 0);
    return { top, height: this.height, bottom: top + this.height };
  }
}

export function foldFixture({ count = 10, phone = false, view = 'full', storage = null, bootstrap = null, workspaceId = 'fold-1161', rows: customRows = null } = {}) {
  const previous = globalThis.document, listeners = new Set(book.listeners), scopes = new Map(book.scopes);
  const observers = [], frames = new Map(); let serial = 0;
  class Observer {
    constructor(callback) { this.callback = callback; this.stopped = false; observers.push(this); }
    observe() {} disconnect() { this.stopped = true; }
  }
  const store = storage ?? (() => {
    const map = new Map();
    return { map, getItem: k => map.has(k) ? map.get(k) : null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k) };
  })();
  const doc = { activeElement: null, createElement: tag => new Row(tag, doc) };
  const newMessage = doc.createElement('button');
  for (const drawing of ['pencilGlyph', 'folderPlusGlyph']) {
    const svg = doc.createElement('svg');
    svg.dataset[drawing] = '';
    newMessage.append(svg);
  }
  doc.getElementById = id => id === 'new-message' ? newMessage : null;
  doc.createElementNS = (_ns,tag) => doc.createElement(tag);
  withReaderArchive(doc);
  doc.defaultView = { localStorage: store, matchMedia: () => ({matches:phone}), MutationObserver: Observer, ResizeObserver: Observer,
    requestAnimationFrame: callback => { const id = ++serial; frames.set(id,callback); return id; }, cancelAnimationFrame: id => frames.delete(id) };
  if (view === 'none') delete doc.defaultView;
  else if (view === 'partial') doc.defaultView = {localStorage: store, matchMedia: () => ({matches:phone})};
  globalThis.document = doc;
  const list = doc.createElement('div'); list.root = true;
  const moved = [], source = { doc, list, bootstrap, tabStorage: store, outcomes: new Map(), topicLine() {},
    finishPendingTopicName: OutlineRail.prototype.finishPendingTopicName, open: (...args) => moved.push(args) };
  const outcome = OutlineRail.prototype.outcome.call(source, {id:workspaceId,title:'Fold fixture'});
  const rows = customRows ?? Array.from({length:count},(_,i) => ({id:'t'+i,title:'Topic '+i,workspace_id:outcome.id,list_position:100-i,unread:i===7?3:0,state:'active',archived:false}));
  const pages = new TopicPages('fold-1161-instance',outcome.id,null);
  pages.loaded = new Map(rows.map(row => [row.id,row])); pages.started = true;
  const opens = [], reads = [];
  const rail = new TopicRail({pages,...outcome.parts,area:outcome.own,reader:'fold-reader',
    read: async args => { reads.push(args); return {instance_id:pages.instanceId,items:rows,next_cursor:null}; },
    // This adapter has no automatic MutationObserver delivery. A changed
    // TopicRail paint supplies its child/current-row notification explicitly.
    open:(...args) => opens.push(args),denied:()=>false,
    painted:()=>outcome.fold?.mutations?.callback([{type:'childList',target:outcome.parts.host}])});
  const flush = () => { const queued = [...frames.values()]; frames.clear(); for (const fn of queued) fn(); };
  const emit = (target,type,options = {}) => {
    const event = {target,button:0,detail:1,prevented:false,stopped:false,preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},...options};
    outcome.own.dispatch(type, event);
    if (type === 'click' && !event.stopped) target.onclick?.(event);
    return event;
  };
  const close = () => { outcome.fold?.dispose(); rail.disposeProjection(); globalThis.document = previous; book.listeners = listeners; book.scopes = scopes; };
  return {doc,storage:store,outcome,area:outcome.own,host:outcome.parts.host,button:outcome.parts.foldButton,footer:outcome.own.querySelector('.ol-topic-foot'),rail,rows,opens,reads,observers,frames,flush,emit,close};
}

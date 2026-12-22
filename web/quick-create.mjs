import { railTopicArrow } from './arrow-reach.mjs';
import { onMac } from './writing-input.mjs';
import { keepOnEscape } from './keep-on-escape.mjs';
import { deckBody, textCard, cardText, imageLine } from './deck.mjs';
import { hasTitle } from './creation.mjs';
import { routeHref } from './topic-navigation.mjs';

// Getting something in is one line: type a title, Return or Escape makes it.
// An empty Escape closes without making anything. Purpose, people and the first message are set afterwards, in
// place. Each create goes through the same Core commands as before; an answer
// that never came keeps its exact request, so the next Return sends that same
// request again, and a refusal shows in plain words with the typed text kept.

const copy = structuredClone;
const element = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const AGAIN = ' Press Return to try once more.';

function envelope(bootstrap, kind, target, expected, args) {
  const { authority_id, authority_epoch } = bootstrap.authority;
  return { v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(), kind, target,
    expected: { ...expected, authority: { authority_id, authority_epoch } }, args };
}

// What became of one command: its committed result, or an Error in plain words.
// keep(): the request may have been recorded, so the caller keeps it to send again.
export async function sent(api, request, keep, again = AGAIN) {
  let receipt;
  try { receipt = await api.command(copy(request)); }
  catch (error) { keep(); throw Error(`Not confirmed: ${error.message}.${again}`, { cause: error }); }
  const exact = receipt?.instance_id === request.instance_id && receipt.operation_id === request.operation_id && receipt.kind === request.kind;
  if (exact && receipt.recorded === true && receipt.status === 'committed') return receipt.result;
  const message = receipt?.error?.message ?? 'Theseus did not confirm this.';
  if (exact && (receipt.recorded === true || receipt.error?.code === 'INVALID_ARGUMENT')) throw Object.assign(Error(message), { code: receipt.error?.code });
  keep(); throw Error(message + again);
}

// One outcome from a title: workspace.create with only the title; the owner is
// its team until they add people on its page.
export class OutcomeStart {
  constructor({ api, bootstrap }) { Object.assign(this, { api, bootstrap }); this.pending = null; }
  async create(title) {
    if (!hasTitle(title)) throw Error('Type the outcome’s title, then press Return.');
    if (this.pending?.args.title !== title) this.pending = envelope(this.bootstrap, 'workspace.create', {}, { workspace_revision: 0 },
      { id: 'w-' + crypto.randomUUID().replaceAll('-', ''), title, purpose: '', team: [] });
    const request = this.pending;
    try { await sent(this.api, request, () => {}); }
    catch (error) { if (!error.message.endsWith(AGAIN)) this.pending = null; throw error; }
    this.pending = null;
    return request.args.id;
  }
}

// The pencil sheet follows the card box's first-line and newline rules.
export function notebookWriting(writing, mode, images = []) {
  const card = textCard(writing), title = card.title || 'Notebook page';
  // Before the first card's words: later headings or an unclosed code fence
  // in those words cannot move its images into another card or into code.
  if (images.length) card.words = [images.map(image => imageLine(image.name, image.id)).join('\n'), card.words].filter(Boolean).join('\n\n');
  return { title, card: cardText({ ...card, title }), body: mode === 'note-card'
    ? deckBody({ opening: '', cards: [{ ...card, title, depth: 0 }] }) : card.words };
}

// A new Notebook page may start with writing. The exact identity, title and scope stay
// together until Core confirms or refuses the creation, even after a lost answer.
export class NotebookStart {
  constructor({ api, bootstrap, scope, again = AGAIN }) { Object.assign(this, { api, bootstrap, scope, again }); this.pending = null; }
  async create(title, body = '', attachments = []) {
    if (!hasTitle(title)) throw Error('Type the page’s title, then press Return.');
    if (this.pending && (this.pending.args.title !== title || this.pending.args.body !== body || JSON.stringify(this.pending.args.attachments) !== JSON.stringify(attachments))) throw Error(`First confirm “${this.pending.args.title}”: restore that title and writing, then try again.`);
    this.pending ??= envelope(this.bootstrap, 'memory.create',
      { item_id: 'n-' + crypto.randomUUID().replaceAll('-', ''), owner_scope: copy(this.scope) }, { item_revision: 0 },
      { title, body, attachments: copy(attachments), references: [] });
    const request = this.pending;
    try {
      const result = await sent(this.api, request, () => {}, this.again);
      if (result?.item_id !== request.target.item_id || result.revision !== 1 ||
          result.owner_scope?.kind !== request.target.owner_scope.kind || result.owner_scope?.id !== request.target.owner_scope.id) {
        throw Error('The created page could not be confirmed.' + this.again);
      }
    }
    catch (error) { if (!error.message.endsWith(this.again)) this.pending = null; throw error; }
    this.pending = null;
    return request.target.item_id;
  }
}

// One topic from a title, through the private opening Core already keeps:
// opening.save with the title (and the message it answers), then
// opening.publish. With nothing written, Core starts the topic with no
// message, or, started from a message, with that message quoted. The opening
// and topic identities stay the same across every Return, so a request whose
// answer was lost is sent again whole.
export class TopicStart {
  constructor({ api, bootstrap, workspace, participants = [], source = null, body = '', folderId = null }) {
    Object.assign(this, { api, bootstrap, workspace, participants, source, body, folderId });
    this.renew(); this.started = []; this.seen = [];
  }
  renew() {
    const id = () => crypto.randomUUID().replaceAll('-', '');
    this.opening = 'o-' + id(); this.topic = 't-' + id(); this.revision = 0; this.savedTitle = null; this.save = null; this.publish = null;
  }
  async start(title) {
    if (!hasTitle(title)) throw Error('Type the topic’s title, then press Return.');
    if (this.savedTitle !== title) {
      if (this.save?.args.title !== title) this.save = envelope(this.bootstrap, 'opening.save', { opening_id: this.opening }, { opening_revision: this.revision },
        { workspace_id: this.workspace, topic_id: this.topic, title, participants: [...this.participants], body: this.body, attachments: [],
          ...(this.folderId ? { folder_id: this.folderId } : {}),
          ...(this.source ? { source_message_id: this.source } : {}) });
      const request = this.save;
      let result;
      try { result = await sent(this.api, request, () => {}); }
      catch (error) {
        if (!error.message.endsWith(AGAIN)) this.save = null;
        // Its topic identity is taken (a lost first save landed elsewhere): start afresh.
        if (error.code === 'REVISION_CONFLICT' && this.revision === 0) { this.renew(); throw Error('That did not start. Press Return to start it now.', { cause: error }); }
        if (error.code === 'OPENING_CLOSED') { const topic = await this.published(); if (topic) return topic; }
        throw error;
      }
      this.revision = result.opening_revision; this.savedTitle = title; this.save = null; this.publish = null;
    }
    this.publish ??= envelope(this.bootstrap, 'opening.publish', { opening_id: this.opening }, { opening_revision: this.revision },
      this.source ? { seen: [...this.seen] } : {});
    const request = this.publish;
    try {
      const result = await sent(this.api, request, () => {});
      this.publish = null;
      return result.topic.id;
    } catch (error) {
      if (error.message.endsWith(AGAIN)) throw error;
      this.publish = null;
      if (error.code === 'ALREADY_STARTED') throw await this.alreadyStarted();
      if (error.code === 'OPENING_CLOSED') { const topic = await this.published(); if (topic) return topic; }
      throw error;
    }
  }
  // An earlier Return's publish landed after all: the topic it started.
  async published() {
    const answer = await this.api.view('opening', { opening_id: this.opening }, { readClass: 'foreground' }).catch(() => null);
    return answer?.opening?.state === 'published' ? answer.opening.topic_id : null;
  }
  // Topics already started from the same message: named, so the next Return starts another knowingly.
  async alreadyStarted() {
    const answer = await this.api.view('source_topics', { message_id: this.source, limit: 20 }, { readClass: 'foreground' }).catch(() => null);
    const items = Array.isArray(answer?.items) ? answer.items : [];
    this.started = items; this.seen = items.map(item => item.id);
    const words = items.length === 1 ? 'A topic was already started from this message.' : `${items.length || 'Some'} topics were already started from this message.`;
    return Object.assign(Error(`${words} Continue there, or press Return to start this one anyway.`),
      { links: items.map(item => ({ id: item.id, href: routeHref({ kind: 'topic', id: item.id }), title: (item.title || 'Untitled topic') + (item.title_truncated ? '…' : '') })) });
  }
}

// The line itself: an input sized to a sentence and a quiet status after it.
// submit(text) resolves when made (the caller moves on) or throws an Error
// whose words are shown, with any links it carries; the text stays as typed.
// The line's input and unanswered creation belong to this document.
export function hasPendingQuickCreate(doc) {
  return Array.from(doc.querySelectorAll?.('.one-line > input') ?? [])
    .some(input => input.value || input.getAttribute('aria-busy') === 'true');
}

const railNameWrites = new WeakMap();
export function trackRailNameWrite(doc, write) {
  const pending = railNameWrites.get(doc) ?? new Set();
  railNameWrites.set(doc, pending);
  pending.add(write);
  const settled = () => pending.delete(write);
  write.then(settled, settled);
}
export function pendingRailNameWrites(doc) {
  const pending = railNameWrites.get(doc);
  return pending?.size ? Promise.allSettled(pending) : null;
}

export const keepTopicOpenKey = (event, mac = onMac()) => event.key === 'Enter' && event.shiftKey && !event.altKey &&
  (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);

export class OneLine {
  constructor({ id, label, placeholder = '', value = '', submit, cancel, open = () => {}, className = '', listen, beforeList, leaveTopic }) {
    Object.assign(this, { submit, cancel, open, listen, beforeList });
    this.input = element('input', { id, type: 'text', autocomplete: 'off', enterKeyHint: 'go', placeholder, value, spellcheck: true });
    this.input.setAttribute('aria-label', label);
    this.state = element('p', { className: 'one-line-state', hidden: true });
    this.state.setAttribute('role', 'status');
    this.root = element('div', { className: ['one-line', className].filter(Boolean).join(' ') }, this.input, this.state);
    this.input.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (leaveTopic && railTopicArrow(event, leaveTopic)) return;
      if (keepOnEscape(event, { value: this.input.value, save: () => {
        if (this.busy) this.staying = false;
        else this.go();
      }, close: () => this.cancel?.() })) return;
      if (event.key === 'Enter') {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) this.go({ keepOpen: Boolean(leaveTopic && keepTopicOpenKey(event)) });
      }
    });
    this.input.addEventListener('input', () => { if (!this.busy) this.show(''); });
  }
  show(text, links = [], quiet = false) {
    this.state.replaceChildren(text);
    for (const link of links) {
      const a = element('a', { href: link.href ?? '#', textContent: link.title });
      a.onclick = event => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); this.open(link); };
      this.state.append(' ', a);
    }
    this.state.hidden = !text; this.state.classList.toggle('quiet', quiet);
  }
  showPendingTopic(title) {
    const pending = element('div', { className: 'rail-topic-pending', textContent: title.trim() });
    pending.setAttribute('role', 'status');
    this.pendingTopic = pending;
    this.root.setAttribute('data-pending-topic', '');
    this.input.hidden = true;
    this.root.append(pending);
  }
  clearPendingTopic() {
    if (!this.pendingTopic) return;
    this.pendingTopic.remove(); this.pendingTopic = null;
    this.root.removeAttribute('data-pending-topic');
    this.input.hidden = false;
  }
  async go({ inBackground = false, keepOpen = false } = {}) {
    if (this.busy) return;
    // Escape or leaving can withdraw the request to keep editing while
    // publish is pending. Neither can turn that write into navigation.
    this.staying = keepOpen;
    const inPlace = inBackground || keepOpen;
    this.busy = true; this.input.setAttribute('aria-busy', 'true'); this.show('Starting…', [], true);
    if (inPlace) this.input.readOnly = true;
    try {
      const write = Promise.resolve(this.submit(this.input.value, inBackground, keepOpen));
      if (inPlace) trackRailNameWrite(this.input.ownerDocument, write);
      if (await write !== false) this.show('Saved', [], true);
    }
    catch (error) {
      this.show(error.message, error.links ?? []);
      if (!inPlace) this.input.focus();
    }
    finally {
      if (inPlace) this.input.readOnly = false;
      this.staying = false;
      this.busy = false; this.input.removeAttribute('aria-busy');
    }
  }
  focus(select = false) { this.input.focus(); if (select) this.input.select(); }
}

// Wait until the outside click has its target. Removing the editor during
// pointerdown could move a different row beneath the pointer before release.
export function saveRailNameOnExit(root, leave, pencil = null, listen = (node, ...args) => node.addEventListener(...args)) {
  const doc = root.ownerDocument, controller = new AbortController();
  const tracked = { capture: true, signal: controller.signal };
  let press = null;
  const finish = trackedPress => {
    if (press !== trackedPress) return;
    press = null;
    if (trackedPress.save && root.isConnected) leave();
  };
  listen(doc, 'pointerdown', event => {
    if (!root.isConnected) { controller.abort(); return; }
    if (event.isPrimary && !root.contains(event.target))
      press = { id: event.pointerId, save: !pencil?.contains(event.target) };
  }, tracked);
  listen(doc, 'click', () => { if (press) finish(press); }, tracked);
  for (const type of ['pointerup', 'pointercancel']) listen(doc, type, event => {
    // A secondary click, drag, or canceled press can end without a click event.
    if (press?.id === event.pointerId) {
      const released = press;
      setTimeout(() => finish(released), 0);
    }
  }, tracked);
  listen(root, 'focusout', event => {
    if (!press && !root.contains(event.relatedTarget)) leave();
  }, tracked);
  return () => { press = null; controller.abort(); };
}

// The pencil opens its title line. Pressing it again settles the title in place.
export function lineFromButton({ button, after, line, trigger = () => button }) {
  let stop;
  // The outline has two layouts. Resolve its visible control again on close.
  const expanded = value => {
    button.setAttribute('aria-expanded', value);
    const visible = trigger();
    if (visible !== button) visible.setAttribute('aria-expanded', value);
  };
  const close = (restoreFocus = true) => {
    stop?.(); stop = null;
    line.root.remove(); line.clearPendingTopic(); expanded('false');
    if (restoreFocus) trigger().focus();
  };
  const settle = (fromPencil = false) => {
    // Opening a folded ancestor is not consent to retry a hidden draft.
    if (line.busy) { line.staying = false; return; }
    if (line.pendingTopic || line.awaitingFocus || line.root.closest?.('[hidden]')) return;
    if (hasTitle(line.input.value)) {
      void line.go({ inBackground: true });
      if (fromPencil) trigger().focus();
    } else line.cancel(fromPencil);
  };
  line.cancel = close;
  expanded('false');
  button.onclick = () => {
    if (line.root.isConnected) { settle(true); return; }
    const list = line.beforeList?.();
    if (list) list.before(line.root);
    else after.after(line.root);
    expanded('true');
    const visible = trigger();
    stop = saveRailNameOnExit(line.root, settle, visible, line.listen);
    line.focus();
    if (visible !== button) line.input.scrollIntoView({ block: 'center' });
  };
  return close;
}

// The first sentence of a message, as a topic title: quote marks and spacing
// gone, cut at a word near 120 characters.
export function firstSentence(body) {
  const words = String(body ?? '').split('\n').map(line => line.replace(/^\s*>\s?/, '')).join(' ').replace(/\s+/g, ' ').trim();
  const sentence = words.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? words;
  if (sentence.length <= 120) return sentence;
  const cut = sentence.slice(0, 119), space = cut.lastIndexOf(' ');
  return (space > 60 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, '') + '…';
}

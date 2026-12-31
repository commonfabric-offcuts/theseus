import { actorChoice, actorId } from '../../web/actor-names.mjs';
import { broadcastName, leadingNames } from '../../web/at-names.mjs';
import { readMembers } from '../../web/people.mjs';
import { messageWriter } from '../../web/message-attribution.mjs';
import { MentionPick } from '../../web/mention-pick.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { initials, faceTone } from './cards.mjs';

// Core resolves over the topic and the outcome, without the writer. A
// display name and its fallback handle must both be safe. Two handles that
// differ only by case cannot be distinguished by typing their spelling.
export function mentionMembers(people, reader, team) {
  if (!team) return [];
  const enabled = person => actorId(person) !== reader && person.enabled !== false;
  const known = new Map();
  for (const person of [...people, ...team]) known.set(actorId(person), person);
  const handles = new Set(), collisions = new Set(), resolution = [];
  for (const [id, person] of known) {
    if (!enabled(person)) continue;
    const key = id.toLowerCase();
    if (handles.has(key)) collisions.add(key);
    handles.add(key);
    resolution.push({ id, name: person.name_truncated ? null : person.name });
  }
  // Core strips trailing periods. A partial handle can become another
  // person's ID or a broadcast, e.g. @all. or @pat,other.
  const safe = token => token && !/[^a-zA-Z0-9_.-]/.test(token) && !token.endsWith('.') &&
    !broadcastName(token) && !collisions.has(token.toLowerCase());
  const eligible = people.filter(person => enabled(person) && enabled(known.get(actorId(person))) &&
    (!person.outside || person.receiving !== false) && safe(actorId(person)));
  return eligible.map(person => ({
    ...person, id: actorId(person),
    preferName: Boolean(person.kind === 'human' && !person.name_truncated && safe(person.name) &&
      leadingNames('@' + person.name, resolution)[0] === actorId(person)),
    choiceLabel: () => actorChoice(person, eligible),
  }));
}

const rootOf = item => item.stack_position?.root_id ?? item.dossier?.root_id ?? item.id;

export function threadAuthors(messages, target) {
  const authors = new Set();
  if (target && messages) for (const item of messages.values()) {
    if (rootOf(item) === rootOf(target) && !item.removal && !item.withdrawal && !item.withheld && !item.whisper) {
      authors.add(messageWriter(item));
    }
  }
  return authors;
}

function scroller(field) {
  for (let parent = field.parentElement; parent; parent = parent.parentElement) {
    if (/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return field.ownerDocument.scrollingElement;
}

// The Knowledge panel reserves scroll padding for its sticky title. Feed
// holds its own title above the thread as the document scrolls.
function roomAbove(box, top) {
  const doc = box.ownerDocument;
  const viewport = doc.defaultView.visualViewport;
  let edge = Math.max(viewport?.offsetTop ?? 0, box.getBoundingClientRect().top);
  if (box === doc.scrollingElement) {
    for (const header of doc.querySelectorAll('#clew > .held-header, #phone-nav')) {
      if (getComputedStyle(header).position === 'sticky') edge += header.offsetHeight;
    }
    edge += doc.querySelector('#held .held-line')?.offsetHeight ?? 0;
  } else edge += parseFloat(getComputedStyle(box).scrollPaddingTop) || 0;
  return Math.max(1, Math.min(6, Math.floor((top - edge - 8) / 36)));
}

// MentionPick owns query detection, matching, unambiguous public tokens,
// stale-row checks, composition and insertion. Clew supplies the audience and layout.
class InlineMentions extends MentionPick {
  // A short page may have no scroll range. Supply just enough after
  // the editor while the choices are open, even when the list shrinks.
  holdLine(top) {
    const { field, list } = this;
    const box = scroller(field);
    this.space?.remove();
    if (!list.hidden) {
      if (this.below === undefined) {
        const win = this.doc.defaultView, view = win.visualViewport;
        const edge = Math.min(view ? view.offsetTop + view.height : win.innerHeight,
          box === this.doc.scrollingElement ? Infinity : box.getBoundingClientRect().bottom);
        this.below = !win.matchMedia('(max-width: 760px)').matches &&
          edge - top - field.offsetHeight >= 8 + Math.min(6, list.children.length) * 36;
      }
      list.toggleAttribute('data-below', this.below);
      list.style.setProperty('--choice-rows', this.below ? 6 : roomAbove(box, top));
      if (this.below) field.after(list);
      else field.before(list);
    }
    const needed = box.scrollTop + field.getBoundingClientRect().top - top;
    if (!list.hidden && needed > box.scrollHeight - box.clientHeight) {
      const end = field.closest('.reply-box, .knowledge-form, .room-edit');
      this.space ??= this.doc.createElement('div');
      this.space.setAttribute('aria-hidden', 'true');
      end.after(this.space);
      const start = this.space.getBoundingClientRect().top - box.getBoundingClientRect().top;
      const offset = box === this.doc.scrollingElement ? 0 : box.scrollTop;
      this.space.style.height = Math.max(0, Math.ceil(needed + box.clientHeight - start - offset)) + 'px';
    }
    box.scrollTop = needed;
  }
  edges() {
    const { list } = this;
    list.toggleAttribute('data-left', list.scrollLeft > 0);
    list.toggleAttribute('data-right', list.scrollWidth - list.clientWidth - list.scrollLeft > 1);
  }
  ensureList() {
    if (!this.list) {
      super.ensureList();
      this.list.addEventListener('scroll', () => this.edges());
    }
    // Let shared paint create its verified options off document. Scrolling
    // an option into view before sorting would also move the editing line.
    this.list.remove();
  }
  paint(selectedId) {
    const before = this.field.getBoundingClientRect().top;
    const desired = this.active;
    super.paint(selectedId);
    if (!this.open) return;
    const { field, list } = this;
    const authors = this.authors();
    const rank = option => Number(authors.has(option.dataset.actorId));
    const rows = [...list.children].sort((a, b) =>
      rank(b) - rank(a) || a.dataset.label.localeCompare(b.dataset.label, undefined, { sensitivity: 'base' }));
    this.active = selectedId === undefined ? Math.min(desired, rows.length - 1) :
      rows.findIndex(row => row.dataset.actorId === selectedId);
    rows.forEach((row, index) => {
      row.setAttribute('aria-selected', String(index === this.active));
      const face = this.doc.createElement('span');
      face.className = 'message-face';
      face.dataset.tone = faceTone(row.dataset.actorId);
      face.setAttribute('aria-hidden', 'true');
      face.textContent = initials(row.dataset.label);
      row.prepend(face);
    });
    const chosen = rows[this.active];
    if (chosen) field.setAttribute('aria-activedescendant', chosen.id);
    else field.removeAttribute('aria-activedescendant');
    list.replaceChildren(...rows);
    this.holdLine(before);
    if (!chosen) return this.edges();
    const item = chosen.getBoundingClientRect(), area = list.getBoundingClientRect();
    if (item.top < area.top) list.scrollTop -= area.top - item.top;
    if (item.bottom > area.bottom) list.scrollTop += item.bottom - area.bottom;
    if (item.left < area.left + 10) list.scrollLeft -= area.left + 10 - item.left;
    if (item.right > area.right - 10) list.scrollLeft += item.right - area.right + 10;
    this.edges();
  }
  hide() {
    this.below = undefined;
    const top = this.list?.isConnected && !this.list.hidden ? this.field.getBoundingClientRect().top : null;
    super.hide();
    if (top !== null && this.field.isConnected) this.holdLine(top);
    else this.space?.remove();
  }
  close() {
    super.close();
    this.snapshot = this.check = null;
  }
  async pick(row) {
    // Someone joining the outcome can shadow even a public handle.
    // A later choice, edit, dismissal or repaint supersedes this check.
    const query = this.query;
    const check = this.check = this.readRoster();
    const latest = await check.catch(() => null);
    if (this.check !== check || query !== this.query || !row.isConnected) return;
    this.check = null;
    if (!latest) return this.close();
    this.snapshot = latest;
    super.pick(row);
  }
  async readRoster() {
    const { api, bootstrap, signal, topicId } = this.options;
    const instance = bootstrap.instance_id;
    const header = this.mentionTopic?.() ??
      checkedView(await api.view('topic', { topic_id: topicId }, { signal }), instance);
    if (signal.aborted || header.topic.id !== topicId) return null;
    const roster = header.participants;
    const team = await readMembers({ view: (name, args, opts) => api.view(name, args, { ...opts, signal }) },
      instance, header.topic.workspace_id);
    return { roster, team };
  }
  choices() {
    const people = this.mentionTopic?.()?.participants;
    if (!this.snapshot) {
      const pending = this.snapshot = {};
      this.readRoster().then(result => {
        if (!result || pending !== this.snapshot || this.options.signal.aborted) return;
        this.snapshot = result;
        this.refresh();
      }).catch(() => {}); // No suggestions if the full audience is unavailable.
    }
    return mentionMembers(people ?? this.snapshot.roster ?? [], this.options.bootstrap.actor, this.snapshot.team);
  }
}

export function mountMentions(field, options, target) {
  const { signal, api } = options;
  const picker = new InlineMentions({
    field, admits: () => field === field.ownerDocument.activeElement && !field.readOnly && !signal.aborted &&
      !api.peopleChecking && !api.signedOut,
    members: () => picker.choices(),
    broadcast: () => null, // Reserve broadcast words without offering a broadcast.
    insert(text) {
      if (!field.ownerDocument.execCommand('insertText', false, text)) {
        field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    },
    // Ask the shared picker to watch for selection changes without a keyup.
    onQueryChange() {},
  });
  picker.options = options;
  picker.mentionTopic = options.mentionTopic;
  picker.authors = () => threadAuthors(options.messages?.(), target);
  field.addEventListener('input', () => picker.update(), { signal });
  signal.addEventListener('abort', () => picker.dispose(), { once: true });
  return picker;
}

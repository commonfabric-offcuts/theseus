import { actorChoice, actorId } from '../../web/actor-names.mjs';
import { broadcastName, leadingNames } from '../../web/at-names.mjs';
import { readMembers } from '../../web/people.mjs';
import { messageWriter } from '../../web/message-attribution.mjs';
import { MentionPick } from '../../web/mention-pick.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { initials, faceTone } from './cards.mjs';

// Only offer topic participants. Core also considers outcome members when
// resolving a name, with handles ahead of display names. Until that read
// succeeds only public handles are safe. The writer is absent from both sets.
export function mentionMembers(people, reader, team) {
  const enabled = person => actorId(person) !== reader && person.enabled !== false;
  const eligible = people.filter(person => enabled(person) && (!person.outside || person.receiving !== false));
  // A newer team page can carry a rename that the open topic hasn't seen.
  const known = new Map();
  for (const person of [...people, ...(team ?? [])]) known.set(actorId(person), person);
  const resolution = team && [...known.values()].filter(enabled).map(person => ({
    id: actorId(person), name: person.name_truncated ? null : person.name,
  }));
  return eligible.map(person => ({
    ...person, id: actorId(person),
    preferName: Boolean(resolution && person.kind === 'human' && person.name && !person.name_truncated &&
      !broadcastName(person.name) && leadingNames('@' + person.name, resolution)[0] === actorId(person)),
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
    this.snapshot = null;
  }
  async pick(row) {
    // For you has no live topic subscription. Verify its displayed row
    // again, and check every name token against current team membership.
    if (!this.mentionTopic || row.dataset.token !== row.dataset.actorId) {
      const query = this.query;
      const latest = await this.readRoster().catch(() => null);
      if (query !== this.query || !row.isConnected) return;
      if (!latest) return this.close();
      this.snapshot = latest;
    }
    super.pick(row);
  }
  needsTeam(roster) {
    return roster.some(person => actorId(person) !== this.options.bootstrap.actor && person.kind === 'human' &&
      person.name && !person.name_truncated && person.name !== actorId(person));
  }
  async readRoster() {
    const { api, bootstrap, signal, topicId } = this.options;
    const instance = bootstrap.instance_id;
    const header = this.mentionTopic?.() ??
      checkedView(await api.view('topic', { topic_id: topicId }, { signal }), instance);
    if (signal.aborted || header.topic.id !== topicId) return null;
    const roster = header.participants;
    const team = this.needsTeam(roster)
      ? await readMembers({ view: (name, args, opts) => api.view(name, args, { ...opts, signal }) },
        instance, header.topic.workspace_id).catch(() => undefined) : undefined;
    return { roster, team };
  }
  choices() {
    const people = this.mentionTopic?.()?.participants;
    if (people && !this.needsTeam(people)) return mentionMembers(people, this.options.bootstrap.actor);
    if (!this.snapshot) {
      const pending = this.snapshot = {};
      this.readRoster().then(result => {
        if (!result || pending !== this.snapshot || this.options.signal.aborted) return;
        this.snapshot = result;
        this.refresh();
      }).catch(() => {}); // Keep only independently safe public handles.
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

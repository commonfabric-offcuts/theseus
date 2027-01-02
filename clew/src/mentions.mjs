import { actorChoice, actorId } from '../../web/actor-names.mjs';
import { broadcastName, leadingNames } from '../../web/at-names.mjs';
import { readMembers } from '../../web/people.mjs';
import { messageWriter } from '../../web/message-attribution.mjs';
import { WritingInput } from '../../web/writing-input.mjs';
import { NotebookEditHistory } from '../../web/notebook-edit-history.mjs';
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
      // Keep the opening side as the query changes, but let a wider
      // result set scroll within the space left below the typing line.
      const win = this.doc.defaultView;
      let rowsBelow = 0;
      if (this.below !== false && !win.matchMedia('(max-width: 760px)').matches) {
        const view = win.visualViewport;
        const edge = Math.min(view ? view.offsetTop + view.height : win.innerHeight,
          box === this.doc.scrollingElement ? Infinity : box.getBoundingClientRect().bottom);
        rowsBelow = Math.floor((edge - top - field.getBoundingClientRect().height - 8) / 36);
      }
      this.below ??= rowsBelow >= Math.min(6, list.children.length);
      list.toggleAttribute('data-below', this.below);
      list.style.setProperty('--choice-rows', this.below ? Math.max(1, Math.min(6, rowsBelow)) : roomAbove(box, top));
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
  pending = new Set();

  pick(row) {
    if (!row.isConnected || !this.query || !this.current()) return;
    // Use the exact displayed roster for the shared picker's synchronous
    // insertion. A slow check must never eat the next keystroke.
    const { actorId, token } = row.dataset;
    const { start } = this.query;
    super.pick(row);
    const value = this.field.value;
    if (this.query || !value.startsWith('@' + token, start)) return;
    const choice = { start, actorId, token, value };
    this.pending.add(choice);
    choice.done = this.verify(choice).finally(() => this.pending.delete(choice));
    return choice.done;
  }
  cancelSubmit() {
    const request = this.waiting;
    this.waiting = null;
    request?.cancel?.();
  }
  track() {
    this.cancelSubmit();
    // A check belongs to this occurrence alone. Follow edits on either
    // side, and retire it if the writer edits or removes the name.
    const value = this.field.value;
    for (const choice of this.pending) {
      const { start, token, value: previous } = choice;
      if (previous === value) continue;
      const end = start + token.length + 1;
      const moved = start + value.length - previous.length;
      if (moved >= 0 && value.endsWith(previous.slice(start)) && this.field.selectionStart <= moved) {
        choice.start = moved;
      } else if (!value.startsWith(previous.slice(0, end)) || /[A-Za-z0-9_-]/.test(value[end] ?? '')) {
        this.pending.delete(choice);
      }
      choice.value = value;
    }
  }
  async verify(choice) {
    const latest = await this.readRoster().catch(() => null);
    const { field, options } = this;
    if (options.signal.aborted || !field.isConnected || !this.pending.has(choice)) return false;
    // A failed refresh is not evidence of a different recipient. Leave
    // the completed name intact, as for a manually typed mention.
    if (!latest) return true;
    const { start, token, actorId } = choice;
    const fresh = mentionMembers(latest.roster, options.bootstrap.actor, latest.team);
    if (fresh.some(p => p.id === actorId && (p.id === token || p.preferName && p.name === token))) return true;
    if (field.value !== choice.value || field.readOnly || field.disabled) return false;
    this.pending.delete(choice);
    field.setRangeText('', start + 1, start + token.length + 1, 'preserve');
    if (field.ownerDocument.activeElement === field || this.waiting) {
      this.snapshot = latest;
      field.focus({ preventScroll: true });
      field.setSelectionRange(start + 1, start + 1);
    }
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return false;
  }
  async whenChecked(action, version, cancel) {
    if (this.waiting || this.options.signal.aborted) return;
    if (!this.pending.size) return action();
    // Never send a different draft from the one the writer submitted.
    const value = this.field.value, submitted = version?.();
    const request = this.waiting = { cancel };
    const ok = await Promise.all([...this.pending].map(choice => choice.done));
    if (request !== this.waiting) return;
    this.waiting = null;
    if (ok.every(Boolean) && !this.options.signal.aborted && this.field.value === value &&
        submitted === version?.()) return action();
  }
  async readRoster() {
    const { api, bootstrap, signal, topicId } = this.options;
    const instance = bootstrap.instance_id;
    // The open feed may not have received a guest addition or rename yet.
    const header = checkedView(await api.view('topic', { topic_id: topicId }, { signal }), instance);
    if (signal.aborted || header.topic.id !== topicId) return null;
    const roster = header.participants;
    const team = await readMembers({ view: (name, args, opts) => api.view(name, args, { ...opts, signal }) },
      instance, header.topic.workspace_id);
    return { roster, team };
  }
  choices() {
    if (!this.snapshot) {
      const pending = this.snapshot = {};
      this.readRoster().then(result => {
        if (!result || pending !== this.snapshot || this.options.signal.aborted) return;
        this.snapshot = result;
        this.refresh();
      }).catch(() => {}); // No suggestions if the full audience is unavailable.
    }
    return mentionMembers(this.snapshot.roster ?? [], this.options.bootstrap.actor, this.snapshot.team);
  }
}

// Native insertText emits a separate input for each line and separator.
// Apply the shared line move once, with its final caret already in place,
// so history and autosave both see one complete edit.
class ClewWritingInput extends WritingInput {
  lineEdit({ text, from, to, start, end }) {
    const { field } = this;
    field.setRangeText(text, from, to);
    field.setSelectionRange(start, end);
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }));
    return true;
  }
}

export function mountWritingField(field, options, target) {
  const { signal, api } = options;
  const input = new ClewWritingInput({ field });
  // WebKit can undo the preceding typing together with a replacement. Use
  // the same bounded textarea history as Notebook, including its caret
  // snapshots. Replays fire input so each surface still owns its draft.
  const history = new NotebookEditHistory({ field, readOnly: () => field.disabled || field.readOnly });
  const picker = new InlineMentions({
    field, admits: () => field === field.ownerDocument.activeElement && !field.readOnly && !signal.aborted &&
      !api.peopleChecking && !api.signedOut,
    members: () => picker.choices(),
    broadcast: () => null, // Reserve broadcast words without offering a broadcast.
    insert: text => input.insertText(text),
    // Ask the shared picker to watch for selection changes without a keyup.
    onQueryChange() {},
  });
  // The picker takes plain arrows in capture. Modified arrows move lines.
  field.addEventListener('keydown', event => {
    if (event.defaultPrevented || picker.composing || field.disabled || field.readOnly) return;
    if (!history.key(event)) history.aroundKey(event, () => input.writingKey(event));
  }, { signal });
  // A restored or newly cleared draft is a new Undo boundary, even when
  // the next input is a programmatic insertion without a beforeinput.
  picker.resetHistory = () => history.reset({ text: field.value,
    selection: [field.selectionStart, field.selectionEnd, field.selectionDirection] });
  picker.options = options;
  picker.authors = () => threadAuthors(options.messages?.(), target);
  field.addEventListener('input', () => { picker.track(); picker.update(); }, { signal });
  signal.addEventListener('abort', () => { history.close(); picker.dispose(); }, { once: true });
  return picker;
}

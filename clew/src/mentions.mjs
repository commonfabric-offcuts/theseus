import { actorChoice, actorId } from '../../web/actor-names.mjs';
import { messageWriter } from '../../web/message-attribution.mjs';
import { MentionPick } from '../../web/mention-pick.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { initials, faceTone } from './cards.mjs';

// The topic opening is the authority for names. Thread history affects the
// ordering only. Never manufacture a mention from an old message or byline.
export function mentionMembers(people, reader) {
  const eligible = people.filter(person => actorId(person) !== reader && person.enabled !== false &&
    (!person.outside || person.receiving !== false));
  return eligible.map(person => ({
    ...person, id: actorId(person),
    preferName: person.kind === 'human' && !person.name_truncated,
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
// stale-row checks, composition and insertion. Only presentation differs.
class InlineMentions extends MentionPick {
  // A short page may have no scroll range. Supply just enough after
  // the editor while the choices are open, even when the list shrinks.
  holdLine(top) {
    const { field, list } = this;
    const box = scroller(field);
    this.space?.remove();
    if (!list.hidden) {
      list.style.setProperty('--choice-rows', roomAbove(box, top));
      field.before(list);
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
  ensureList() {
    super.ensureList();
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
    if (!chosen) return;
    const item = chosen.getBoundingClientRect(), area = list.getBoundingClientRect();
    if (item.top < area.top) list.scrollTop -= area.top - item.top;
    if (item.bottom > area.bottom) list.scrollTop += item.bottom - area.bottom;
    if (item.left < area.left + 10) list.scrollLeft -= area.left + 10 - item.left;
    if (item.right > area.right - 10) list.scrollLeft += item.right - area.right + 10;
  }
  hide() {
    const top = this.list?.isConnected && !this.list.hidden ? this.field.getBoundingClientRect().top : null;
    super.hide();
    if (top !== null && this.field.isConnected) this.holdLine(top);
    else this.space?.remove();
  }
  key(event) {
    if (this.open && event.key === 'Enter' && !this.composing && !event.isComposing && event.keyCode !== 229 &&
        (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || this.active < 0)) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    return super.key(event);
  }
}

export function mountMentions(field, options, target) {
  const { signal, api, bootstrap, participants, topicId } = options;
  let roster, loading;
  const picker = new InlineMentions({
    field, admits: () => field === field.ownerDocument.activeElement && !field.readOnly && !signal.aborted && !api.peopleChecking,
    members() {
      // For you can open a reply in another topic without visiting it.
      if (!participants && !roster && !loading) {
        loading = api.view('topic', { topic_id: topicId }, { signal }).then(answer => {
          const header = checkedView(answer, bootstrap.instance_id);
          if (signal.aborted || header.topic.id !== topicId) return;
          roster = header.participants;
          picker.refresh();
        }).catch(() => {}).finally(() => { loading = null; });
      }
      return mentionMembers(participants?.() ?? roster ?? [], bootstrap.actor);
    },
    insert(text) {
      if (!field.ownerDocument.execCommand('insertText', false, text)) {
        field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    },
    // Ask the shared picker to watch for selection changes without a keyup.
    onQueryChange() {},
  });
  picker.authors = () => threadAuthors(options.messages?.(), target);
  field.addEventListener('input', () => picker.update(), { signal });
  signal.addEventListener('abort', () => picker.dispose(), { once: true });
  return picker;
}

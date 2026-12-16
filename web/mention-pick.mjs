import { opaquePersonId, paintActorChoice } from './actor-names.mjs';
import { broadcastName, broadcasts, leadingNames } from './at-names.mjs';
import { markSeatEnded } from './people.mjs';
import { appendOutside } from './outside-agent.mjs';

export function markMentionSeat(row, ended, scope = row) {
  const hoverHints = !scope.closest?.('.for-you-reply');
  markSeatEnded(row, ended, '', hoverHints);
  if (!hoverHints && row.title === 'seat ended') row.removeAttribute('title');
  if (!hoverHints && ended) row.setAttribute('aria-description', 'Seat ended');
  else if (row.getAttribute('aria-description') === 'Seat ended') row.removeAttribute('aria-description');
}

// Completion changes only writing. Core still owns leading-@ addressing.
export function mentionQuery(value, start, end = start) {
  if (start !== end) return null;
  const match = /(?:^|[\s([{,:;!?])@([A-Za-z0-9_.-]*)$/.exec(value.slice(0, start));
  if (!match) return null;
  return { start: start - match[1].length - 1,
    end: start + (value.slice(start).match(/^[A-Za-z0-9_.-]*/)?.[0].length ?? 0), filter: match[1].toLowerCase() };
}
export function mentionChoices(members, filter) {
  const unique = new Map();
  for (const person of members) if (person.enabled !== false && !unique.has(person.id)) unique.set(person.id, person);
  const prefix = filter.toLowerCase();
  return [...unique.values()].filter(({id, name}) => id.toLowerCase().startsWith(prefix) || name?.toLowerCase().startsWith(prefix))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function mentionToken({ id, name, preferName }, members, allowOpaqueId, reserveBroadcast) {
  const fallback = !allowOpaqueId && opaquePersonId(id) || reserveBroadcast && broadcastName(id) ? null : id;
  if (!preferName || !name || /[^A-Za-z0-9_.-]/.test(name) || name.endsWith('.') ||
      reserveBroadcast && broadcastName(name)) return fallback;
  const enabled = members.filter(person => person.enabled !== false);
  const key = name.toLowerCase();
  // Shared names must be chosen in To when there is no public handle.
  if (enabled.some(other => other.id !== id && (other.id.toLowerCase() === key || other.name?.toLowerCase() === key))) return fallback;
  return leadingNames(`@${name}`, enabled)[0] === id ? name : fallback;
}

export class MentionPick {
  constructor({field, members, admits, insert, broadcast, allowOpaqueId = false}) {
    Object.assign(this, {field, members, admits, insert, broadcast, allowOpaqueId});
    this.active = 0; this.query = null; this.list = null; this.listeners = [];
    const on = (type, handler, capture = false) => {
      field.addEventListener(type, handler, capture); this.listeners.push([type, handler, capture]);
    };
    on('click', () => this.update());
    on('keyup', event => { if (['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) this.update(); });
    on('blur', event => { if (!this.list?.contains(event.relatedTarget)) this.close(); });
    on('compositionstart', () => { this.composing = true; this.close(); });
    on('compositionend', () => { this.composing = false; this.update(); });
    // Take completion keys/Escape before the surface can send, indent or close.
    on('keydown', event => this.key(event), true);
  }
  get open() { return Boolean(this.query && this.list && !this.list.hidden); }
  current() {
    return !this.composing && this.admits() && !this.field.disabled
      ? mentionQuery(this.field.value, this.field.selectionStart, this.field.selectionEnd) : null;
  }
  update() {
    const query = this.current();
    if (!query) { this.close(); return; }
    if (!this.query || this.query.start !== query.start || this.query.filter !== query.filter) {
      this.active = 0;
      this.chosenByArrow = false;
    }
    this.query = query;
    this.paint();
  }
  ensureList() {
    if (this.list) return;
    this.doc = this.field.ownerDocument;
    this.list = this.doc.createElement('div'); this.list.className = 'mention-pick';
    this.list.id = `${this.field.id}-mentions`; this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-label', 'People to mention');
    // Keep mouse focus in the field. Touch must retain its native click.
    this.list.addEventListener('mousedown', event => event.preventDefault());
    this.field.after(this.list);
  }
  broadcastMatch(query) {
    const choice = this.broadcast?.();
    if (!choice || !['everyone', 'all', 'here'].some(token => token.startsWith(query.filter))) return null;
    const value = this.field.value;
    const before = value.slice(0, query.start).replaceAll('@', 'a');
    const after = value.slice(query.end).replaceAll('@', 'a');
    return broadcasts(`${before}@everyone${after}`) ? choice : null;
  }
  paint(selectedId) {
    const members = this.members();
    const choices = mentionChoices(members, this.query.filter)
      .map(person => ({ person, token: mentionToken(person, members, this.allowOpaqueId, Boolean(this.broadcast)) })).filter(({ token }) => token);
    const broadcast = this.broadcastMatch(this.query);
    if (!choices.length && !broadcast) { this.close(); return; }
    this.ensureList();
    if (broadcast) choices.push({ person: { id: '' }, token: 'everyone' });
    const selected = choices.findIndex(({ person }) => person.id === selectedId);
    this.active = selected >= 0 ? selected : Math.max(0, Math.min(this.active, choices.length - 1));
    if (broadcast && choices.length === 1 && !this.query.filter && !this.chosenByArrow) this.active = -1;
    const rows = choices.map(({ person, token }, index) => {
      const row = this.doc.createElement('button'); row.type = 'button'; row.tabIndex = -1;
      row.dataset.actorId = person.id;
      row.id = `${this.list.id}-${index}`; row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(index === this.active));
      row.dataset.token = token;
      if (!person.id) {
        row.append('@everyone');
        if (Number.isInteger(broadcast.count)) {
          const detail = this.doc.createElement('span');
          detail.className = 'mention-broadcast-note';
          detail.textContent = `all ${broadcast.count} in this topic, this once`;
          row.append(detail);
        }
        row.onclick = () => this.pick(row);
        return row;
      }
      const detail = person.choiceLabel || opaquePersonId(person.id) ? '' : token === person.id ? person.name : person.id;
      const label = person.choiceLabel?.() ?? token;
      row.dataset.label = label;
      paintActorChoice(row, person.id, `@${label}${detail && detail !== token ? ' · ' + detail : ''}`);
      appendOutside(row, person);
      markMentionSeat(row, person.seat_ended, this.field);
      row.onclick = () => this.pick(row); return row;
    });
    this.list.replaceChildren(...rows); this.list.hidden = false;
    this.field.setAttribute('aria-controls', this.list.id); this.field.setAttribute('aria-expanded', 'true');
    this.field.setAttribute('aria-autocomplete', 'list');
    if (this.active >= 0) this.field.setAttribute('aria-activedescendant', `${this.list.id}-${this.active}`);
    else this.field.removeAttribute('aria-activedescendant');
    rows[this.active]?.scrollIntoView?.({block:'nearest'});
  }
  close() {
    this.query = null;
    this.chosenByArrow = false;
    if (!this.list) return;
    this.list.hidden = true; this.list.replaceChildren();
    if (this.field.getAttribute('aria-controls') === this.list.id) {
      for (const attribute of ['aria-controls','aria-activedescendant','aria-autocomplete']) this.field.removeAttribute(attribute);
      this.field.setAttribute('aria-expanded', 'false');
    }
  }
  pick(row) {
    const query = this.current();
    if (!query || !this.query || query.start !== this.query.start) { this.close(); return; }
    const members = this.members();
    const { actorId, token, label } = row.dataset;
    if (!actorId) {
      if (!this.broadcastMatch(query)) { this.paint(); return; }
      const tail = this.field.value.slice(0, query.start) + this.field.value.slice(query.end);
      const body = broadcasts(tail) ? tail : tail ? '@everyone\n\n' + tail : '@everyone ';
      this.close(); this.field.focus({ preventScroll: true });
      this.field.setSelectionRange(0, this.field.value.length);
      this.insert(body);
      this.close(); return;
    }
    const person = mentionChoices(members, query.filter).find(person => person.id === actorId);
    if (!person || mentionToken(person, members, this.allowOpaqueId, Boolean(this.broadcast)) !== token || (person.choiceLabel?.() ?? token) !== label) {
      this.field.focus({preventScroll:true});
      this.query = query;
      this.paint(actorId);
      return;
    }
    const tail = this.field.value.slice(query.end);
    const text = `@${token}${!tail || !/^[\s),:;!?\]}]/.test(tail) ? ' ' : ''}`;
    this.close(); this.field.focus({preventScroll:true});
    this.field.setSelectionRange(query.start, query.end); this.insert(text);
    this.close();
  }
  key(event) {
    if (!this.open || event.defaultPrevented || event.isComposing || this.composing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
    if (!this.current()) { this.close(); return false; }
    if (event.key === 'Escape') this.close();
    else if (['Enter','Tab'].includes(event.key)) {
      if (this.active < 0) { this.close(); return false; }
      this.pick(this.list.children[this.active]);
    }
    else if (['ArrowDown','ArrowUp'].includes(event.key)) {
      const count = this.list.children.length;
      this.chosenByArrow = true;
      this.active = this.active < 0 ? event.key === 'ArrowDown' ? 0 : count - 1 :
        (this.active + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
      this.paint();
    } else return false;
    event.preventDefault(); event.stopPropagation(); return true;
  }
  dispose() {
    this.close(); this.list?.remove();
    for (const args of this.listeners) this.field.removeEventListener(...args);
    this.listeners = [];
  }
}

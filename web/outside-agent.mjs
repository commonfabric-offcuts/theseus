import { dismissPopoverOnPress } from './dismiss.mjs';
import { timeNode } from './times.mjs';

function element(doc, tag, className, text) {
  const node = doc.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function outsideOwner(person) {
  if (person?.outside !== true) return '';
  const owner = person.outside_owner;
  if (!owner) return 'Outside agent';
  if (/ agent$/i.test(owner)) return owner;
  return /['’]s$/i.test(owner) || /['’]$/.test(owner) ? owner + ' agent' : owner + '’s agent';
}

export function outsideName(name, person) {
  return person?.outside === true ? `${name} · OUTSIDE · ${outsideOwner(person)}` : name;
}

export function outsideMark(doc, person) {
  if (person?.outside !== true) return null;
  const mark = element(doc, 'span', 'outside-provenance');
  mark.append(element(doc, 'span', 'outside-tag', 'OUTSIDE'),
    element(doc, 'span', 'outside-owner', outsideOwner(person)));
  return mark;
}

export function appendOutside(node, person) {
  const previous = node.querySelector?.(':scope > .outside-provenance');
  const owner = outsideOwner(person);
  if (previous?.dataset.owner === owner) return;
  if (!owner) {
    previous?.remove();
    return;
  }
  const mark = outsideMark(node.ownerDocument, person);
  mark.dataset.owner = owner;
  if (previous) previous.replaceWith(mark);
  else node.append(mark);
}

export function outsideAudience(participants) {
  return (participants ?? []).filter(person => person.outside === true && person.receiving !== false && person.revoked_at == null);
}

function audienceName(audience) {
  if (!audience?.length) return '';
  const owners = [...new Set(audience.map(outsideOwner))];
  return new Intl.ListFormat(undefined, { type: 'conjunction' }).format(owners);
}

export function paintOutsideWarning(host, audience, manage) {
  host.hidden = !audience.length;
  const key = audience.length ? JSON.stringify(audience.map(person => [person.actor_id, person.outside_owner])) : '';
  if (host.warningKey === key) return;
  host.warningKey = key;
  const names = audienceName(audience);
  host.replaceChildren();
  if (!names) return;
  const doc = host.ownerDocument;
  const line = element(doc, 'span', 'outside-warning-text');
  line.append(element(doc, 'strong', '', `${names} ${audience.length === 1 ? 'reads' : 'read'} this topic.`),
    ' Everything posted here leaves your Mac.');
  const button = element(doc, 'button', 'outside-manage', 'Manage');
  button.type = 'button';
  button.setAttribute('aria-haspopup', 'dialog');
  button.onclick = () => manage(audience[0], button);
  host.append(line, button);
}

const writingHints = new WeakMap();

export function paintOutsideWriting(field, audience) {
  if (!field) return;
  let hint = writingHints.get(field);
  if (!hint && !audience?.length) return;
  const names = audienceName(audience);
  if (!names) {
    if (!hint) return;
    const labels = field.getAttribute('aria-describedby')?.split(/\s+/).filter(id => id !== hint.id) ?? [];
    if (labels.length) field.setAttribute('aria-describedby', labels.join(' '));
    else field.removeAttribute('aria-describedby');
    hint.remove();
    writingHints.delete(field);
    return;
  }
  if (!hint) {
    hint = element(field.ownerDocument, 'span', 'outside-writing-hint');
    hint.id = field.id + '-outside-audience';
    field.before(hint);
    writingHints.set(field, hint);
    const labels = field.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
    field.setAttribute('aria-describedby', [...new Set([...labels, hint.id])].join(' '));
  }
  const words = `${names} can read this`;
  if (hint.textContent !== words) hint.textContent = words;
}

export class OutsideAgentCard {
  constructor({ anchor, name, person, title, nameOf, reader, mayCutOff, mayReissue = () => false, reissue, revoke, close }) {
    Object.assign(this, { anchor, name, person, title, nameOf, reader, mayCutOff, mayReissue, reissue, revoke, close });
    const doc = anchor.ownerDocument, win = doc.defaultView;
    this.host = element(doc, 'div', 'outside-agent-card');
    this.host.tabIndex = -1;
    this.host.setAttribute('role', 'dialog');
    this.host.setAttribute('aria-label', name + ' · Outside agent');
    this.heading = element(doc, 'h2', '', name);
    this.owner = element(doc, 'p', 'outside-card-owner');
    this.fields = element(doc, 'dl', 'outside-card-fields');
    this.action = element(doc, 'button', 'outside-cut-off', 'Cut off now');
    this.action.type = 'button';
    this.action.onclick = () => this.cutOff();
    this.newKey = element(doc, 'button', '', 'New key…');
    this.newKey.type = 'button';
    this.newKey.onclick = () => this.reissue(this.person);
    this.actions = element(doc, 'div', 'outside-invite-actions');
    this.actions.append(this.action, this.newKey);
    this.status = element(doc, 'p', 'outside-card-status');
    this.status.tabIndex = -1;
    this.status.setAttribute('role', 'status');
    this.details = element(doc, 'div', 'outside-card-details');
    this.details.append(this.heading, this.owner, this.fields);
    this.host.append(this.details, this.actions, this.status);
    (anchor.closest('dialog[open], #message-windows') ?? doc.body).append(this.host);
    anchor.setAttribute('aria-expanded', 'true');
    this.dismiss = dismissPopoverOnPress(doc, this.host,
      node => this.host.contains(node) || anchor.contains(node), close);
    this.events = new AbortController();
    const options = { signal: this.events.signal };
    win.addEventListener('resize', () => this.place(), options);
    doc.addEventListener('scroll', () => this.place(), { ...options, capture: true });
    this.paint(person, title);
    this.host.focus({ preventScroll: true });
  }

  place() {
    const win = this.host.ownerDocument.defaultView;
    if (this.anchor.getClientRects().length) this.anchorRect = this.anchor.getBoundingClientRect();
    const rect = this.anchorRect;
    if (!rect) return;
    const { offsetWidth, offsetHeight } = this.host, inset = 12;
    this.host.style.left = Math.max(inset, Math.min(rect.right - offsetWidth, win.innerWidth - offsetWidth - inset)) + 'px';
    const below = rect.bottom + 8, above = rect.top - offsetHeight - 8;
    const top = below + offsetHeight <= win.innerHeight - inset ? below : above;
    this.host.style.top = Math.max(inset, Math.min(top, win.innerHeight - offsetHeight - inset)) + 'px';
  }

  paint(person, title = this.title) {
    const doc = this.host.ownerDocument;
    this.person = person;
    this.title = title;
    appendOutside(this.heading, person);
    this.heading.querySelector('.outside-owner').hidden = true;
    this.owner.textContent = outsideOwner(person);
    const field = (term, value) => {
      const detail = element(doc, 'dd', '');
      detail.append(value);
      return [element(doc, 'dt', '', term), detail];
    };
    const seen = Number.isSafeInteger(person.last_seen) ? timeNode(person.last_seen, doc)
      : `Waiting for ${outsideOwner(person)}`;
    this.fields.replaceChildren(...field('Can read', `${title}, and nothing else`), ...field('Last seen', seen),
      ...field('Let in by', person.invited_by === this.reader ? 'You' : this.nameOf(person.invited_by)));
    const cut = Number.isSafeInteger(person.revoked_at);
    const active = doc.activeElement === this.action;
    this.action.hidden = cut || !this.mayCutOff(person);
    this.action.disabled = Boolean(this.busy);
    this.newKey.hidden = !this.mayReissue(person) || (!cut && person.last_seen != null);
    this.newKey.disabled = Boolean(this.busy);
    this.newKey.textContent = cut ? 'Let back in…' : 'New key…';
    this.status.textContent = cut
      ? `Cut off at ${new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(person.revoked_at)}.${this.newKey.hidden ? ' Letting it back in needs a new key.' : ''}`
      : this.action.hidden ? '' : `Cutting off works at once. What it has already read stays with ${outsideOwner(person)}.`;
    if (cut && active) (this.newKey.hidden ? this.status : this.newKey).focus({ preventScroll: true });
    this.place();
  }

  async cutOff() {
    if (this.busy || this.action.hidden || !this.mayCutOff(this.person)) return;
    this.busy = true;
    this.action.disabled = this.newKey.disabled = true;
    this.status.textContent = 'Cutting off…';
    try {
      const person = await this.revoke(this.person);
      if (this.host.isConnected && person) this.paint(person);
    } catch (error) {
      if (this.host.isConnected) this.status.textContent = error.message || 'Could not confirm the cut-off.';
    } finally {
      this.busy = false;
      this.action.disabled = this.newKey.disabled = false;
    }
  }

  remove(restore) {
    this.dismiss();
    this.events.abort();
    this.host.remove();
    this.anchor.removeAttribute('aria-expanded');
    if (restore) {
      const target = this.anchor.getClientRects().length ? this.anchor : this.anchor.ownerDocument.querySelector('main');
      target?.focus({ preventScroll: true });
    }
  }
}

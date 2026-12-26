import { checkPendingChange } from './pending-change.mjs';
import { actorChoice, actorName, opaquePersonId, paintActorChoice } from './actor-names.mjs';
import { glyph } from './glyphs.mjs';
import { dayStart, shownTime } from './times.mjs';

const count = (n, singular) => `${n} ${singular}${n === 1 ? '' : 's'}`;
const ended = n => n ? ` ${count(n, 'session')} ended.` : '';
const ends = n => `${count(n, 'session')} ${n === 1 ? 'ends' : 'end'} now`;
const possessive = name => `${name}’s`;
function added(ms) {
  const date = new Date(ms);
  return date.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  });
}
function when(ms) {
  if (dayStart(ms) === dayStart(Date.now())) return 'today ' + shownTime(ms);
  return new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function active(ms) {
  const minutes = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} hr ago`;
}

const actions = {
  link: { label: 'New setup link…', confirm: 'Make setup link', kind: 'people.setup_link',
    words: p => `Make a setup link for ${actorName(p)}? It works once, for 60 minutes, and adds a passkey on the device that opens it.` },
  revoke: { label: 'Revoke…', confirm: 'Revoke passkey', kind: 'people.revoke_passkey', danger: true,
    words: (p, key, n) => `Revoke the passkey ${actorName(p)} added ${added(key.added_ms)}? It can’t sign in again${n ? `, and its ${ends(n)}` : ''}.`,
    done: (_p, key, n) => `Revoked the passkey added ${added(key.added_ms)}.${ended(n)}` },
  signOut: { label: 'Sign out everywhere…', confirm: 'Sign out everywhere', kind: 'people.sign_out_all',
    words: p => `Sign ${actorName(p)} out everywhere? ${possessive(actorName(p))} ${ends(p.sessions.length)}. ${p.keys.length === 1 ? 'The passkey keeps' : 'Passkeys keep'} working, so ${actorName(p)} can sign in again.`,
    done: (p, _key, n) => n ? `Signed ${actorName(p)} out of ${count(n, 'session')}.` : `${actorName(p)} had no sessions left to end.` },
  off: { label: 'Switch off…', confirm: 'Switch off', kind: 'people.set_enabled', args: { enabled: false }, danger: true,
    words: p => `Switch ${actorName(p)} off? ${p.sessions.length ? `${possessive(actorName(p))} ${ends(p.sessions.length)}, and passkeys` : 'Passkeys'} stop working until you switch ${actorName(p)} back on. Messages and work stay.`,
    done: (p, _key, n) => `Switched ${actorName(p)} off.${ended(n)}` },
  on: { label: 'Switch back on…', confirm: 'Switch back on', kind: 'people.set_enabled', args: { enabled: true },
    words: p => `Switch ${actorName(p)} back on? Passkeys work again, and ${actorName(p)} signs in afresh.`,
    done: p => `Switched ${actorName(p)} back on.` },
};

function el(doc, tag, className, words) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (words) node.textContent = words;
  return node;
}
function button(doc, words, className, activate) {
  const node = el(doc, 'button', className, words);
  node.type = 'button';
  node.onclick = activate;
  return node;
}

export class PeopleAdminPage {
  constructor({ host, add, person = null, instanceId, read, readReceipt, send, pending = new Map(), current = () => true }) {
    Object.assign(this, { host, add, instanceId, read, readReceipt, send, pending, current });
    this.landingPerson = person;
    this.doc = host.ownerDocument;
    this.people = [];
    this.notices = new Map();
    this.epoch = 0;
    this.summary = el(this.doc, 'p', 'team-summary');
    this.previous = el(this.doc, 'p', 'people-detail');
    this.previous.setAttribute('role', 'status');
    this.feedback = el(this.doc, 'p', 'people-error');
    this.feedback.setAttribute('role', 'alert');
    this.retry = button(this.doc, 'Retry People', null, () => void this.load());
    this.retry.hidden = true;
    this.list = el(this.doc, 'div', 'people-list');
    host.append(this.summary, this.previous, this.feedback, this.retry, this.list);
    add.disabled = true;
    add.onclick = () => this.openAdd();
  }

  // Only Escape dismisses an idle inner form before the whole dialog.
  keepOpen(dismissForm) {
    if (this.busy || !dismissForm || !this.open) return false;
    this.close(true);
    return true;
  }

  cancel() {
    if (!this.busy) return this.close(true);
    const dialog = this.host.closest('dialog');
    if (dialog.requestClose) dialog.requestClose();
    else dialog.close();
  }

  async rows(name, args = {}) {
    const items = [];
    let cursor = null;
    const visited = new Set();
    do {
      const page = await this.read(name, { ...args, limit: 100, ...(cursor === null ? {} : { cursor }) });
      if (!Array.isArray(page.items) || args.person_id && page.person_id !== args.person_id ||
          !(page.next_cursor === null || typeof page.next_cursor === 'string' && page.next_cursor && !visited.has(page.next_cursor))) {
        throw Error('People could not be confirmed.');
      }
      items.push(...page.items);
      cursor = page.next_cursor;
      visited.add(cursor);
    } while (cursor !== null && this.current());
    return items;
  }

  // The two detail views are paged separately; keep the request count in flight
  // bounded even for a directory larger than one page.
  async load({ focus = null } = {}) {
    if (!this.current()) return;
    const epoch = ++this.epoch;
    this.add.disabled = true;
    this.retry.disabled = true;
    this.retry.hidden = true;
    this.previous.textContent = this.feedback.textContent = '';
    let fresh = false;
    try {
      const people = await this.rows('people_admin');
      if (!this.current() || epoch !== this.epoch) return;
      for (const person of people) {
        const { id: person_id } = person;
        const sessions = await this.rows('people_sessions', { person_id });
        if (!this.current() || epoch !== this.epoch) return;
        person.keys = (await this.rows('people_passkeys', { person_id }))
          .filter(key => key.revoked_ms === null).sort((a, b) => a.added_ms - b.added_ms);
        const activeKeys = new Set(person.keys.filter(key => key.suspended_ms === null).map(key => key.credential_id));
        person.sessions = sessions.filter(session => activeKeys.has(session.credential_id));
        if (!this.current() || epoch !== this.epoch) return;
      }
      this.people = people;
      fresh = true;
    } catch {
      if (!this.current() || epoch !== this.epoch) return;
      this.feedback.textContent = 'The current people, passkeys and sessions could not be read.';
      this.retry.hidden = false;
    }
    if (!this.current() || epoch !== this.epoch) return;
    this.retry.disabled = false;
    this.loaded = fresh;
    if (fresh && !this.busy && this.pending.size) {
      const messages = [];
      for (const [slot, attempt] of this.pending) {
        if (!attempt.notice) continue;
        messages.push(attempt.notice);
        this.pending.delete(slot);
      }
      this.previous.textContent = messages.join(' ');
      if (this.pending.size) this.previous.append(el(this.doc, 'span', 'people-pending',
        ' Open the earlier action to check whether it went through.'));
    }
    this.paint(focus);
    if (fresh && this.landingPerson !== null) {
      const card = Array.from(this.list.children).find(node => node.dataset.person === this.landingPerson);
      this.landingPerson = null;
      if (card) {
        const name = card.querySelector('.team-card-name');
        card.scrollIntoView({ block: 'start', behavior: 'instant' });
        name.focus({ preventScroll: true });
      } else {
        this.feedback.textContent = 'This person is no longer in People.';
      }
    }
  }

  paint(focus = null) {
    const { doc, people } = this;
    this.add.disabled = !this.loaded || Boolean(this.link);
    const size = people.length === 1 ? '1 person' : `${people.length} people`;
    const off = people.filter(person => !person.enabled).length;
    this.summary.textContent = !this.loaded && !people.length ? '' : `${size}${off ? `, ${off} switched off` : ''} · ${count(people.reduce((n, p) => n + p.keys.length, 0), 'passkey')} · ${count(people.reduce((n, p) => n + p.sessions.length, 0), 'session')}. Only you see this section.`;
    const order = [...people].sort((a, b) => Number(b.operator) - Number(a.operator) || a.name.localeCompare(b.name));
    if (this.link?.added) {
      const index = order.findIndex(person => person.id === this.link.id);
      if (index > 0) order.unshift(...order.splice(index, 1));
    }
    this.list.replaceChildren(...order.map(person => this.card(person)));
    if (focus) {
      const card = Array.from(this.list.children).find(node => node.dataset.person === focus);
      (card?.querySelector('.people-copy, .people-link-dismiss') ?? card?.querySelector('.team-card-name') ?? this.add).focus();
    }
  }

  card(person) {
    const { doc } = this;
    const card = el(doc, 'article', 'team-card people-card');
    card.dataset.person = person.id;
    if (!person.enabled) card.dataset.off = '';
    const head = el(doc, 'div', 'team-card-heading');
    const name = el(doc, 'h2', 'team-card-name');
    paintActorChoice(name, person.id, opaquePersonId(person.id) ? actorChoice(person, this.people.filter(peer => peer.enabled || peer.id === person.id)) : actorName(person));
    name.tabIndex = -1;
    head.append(el(doc, 'span', 'team-identity-dot'), name, el(doc, 'span', 'team-role',
      person.operator ? 'Owner' : person.enabled ? 'On' : 'Off'));
    card.append(head);
    if (person.operator || !person.enabled) {
      card.append(el(doc, 'p', 'people-detail', person.operator ? 'This Mac’s operator, so always on'
        : `Switched off. Passkeys don’t work until you switch ${actorName(person)} back on.`));
    }
    const section = el(doc, 'section', 'people-passkeys');
    section.append(el(doc, 'h3', 'people-section-title', 'Passkeys'));
    if (!person.keys.length) section.append(el(doc, 'p', 'people-detail', 'No passkey yet. A setup link makes one.'));
    const sessions = new Map();
    for (const session of person.sessions) {
      const list = sessions.get(session.credential_id) ?? [];
      list.push(session);
      sessions.set(session.credential_id, list);
    }
    for (const key of person.keys) section.append(this.passkey(person, key, sessions.get(key.credential_id) ?? []));
    card.append(section);
    const row = el(doc, 'div', 'people-actions');
    const available = person.enabled ? ['link', ...(person.sessions.length ? ['signOut'] : []), ...(person.operator ? [] : ['off'])] : ['on'];
    for (const action of available) row.append(this.opener(action, card, row, person));
    card.append(row);
    if (this.link?.id === person.id) card.append(this.linkPanel(person));
    const notice = this.notices.get(person.id);
    if (notice) {
      const status = el(doc, 'p', 'people-success', '✓ ' + notice);
      status.setAttribute('role', 'status');
      card.append(status);
    }
    return card;
  }

  passkey(person, key, sessions) {
    const { doc } = this;
    const item = el(doc, 'div', 'people-key');
    const head = el(doc, 'div', 'people-key-head');
    const label = el(doc, 'div');
    label.append(el(doc, 'div', null, 'Added ' + added(key.added_ms)),
      el(doc, 'div', 'people-detail', key.last_used_ms ? 'Last used ' + when(key.last_used_ms) : 'Not used yet'));
    if (key.suspended_ms !== null) label.append(el(doc, 'div', 'people-detail', 'Suspended'));
    head.append(glyph('key', doc, 16), label, this.opener('revoke', item, head, person, key, sessions.length));
    item.append(head);
    if (sessions.length) {
      const list = el(doc, 'ul', 'people-sessions');
      for (const session of sessions) {
        const row = el(doc, 'li', null, 'Signed in ' + when(session.created_ms));
        row.append(el(doc, 'span', 'people-detail', ' · last active ' + active(session.last_used_ms ?? session.created_ms)));
        list.append(row);
      }
      item.append(list);
    }
    return item;
  }

  opener(id, host, row, person, key = null, n = 0) {
    const action = actions[id];
    const opener = button(this.doc, action.label, key ? 'quiet people-revoke' : id === 'on' ? 'primary' : null,
      () => this.confirm(action, host, row, opener, person, key, n));
    opener.setAttribute('aria-expanded', 'false');
    opener.disabled = this.add.disabled;
    return opener;
  }

  close(focus = false) {
    if (!this.open) return;
    const { node, opener } = this.open;
    this.open = null;
    node.remove();
    opener.setAttribute('aria-expanded', 'false');
    if (focus) opener.focus();
  }

  confirm(action, host, row, opener, person, key, n) {
    if (this.busy || this.add.disabled || this.link) return;
    this.close();
    const { doc } = this;
    const node = el(doc, 'div', 'people-confirm');
    if (action.danger) node.dataset.danger = '';
    const target = key ? { person_id: person.id, credential_id: key.credential_id } : { person_id: person.id };
    const controls = el(doc, 'div', 'people-buttons');
    const error = el(doc, 'p', 'people-error');
    error.setAttribute('role', 'alert');
    const slot = JSON.stringify([action.kind, target, action.args]);
    const pending = this.pending.get(slot);
    const confirm = button(doc, action.confirm, 'primary', () => this.commit(change));
    const cancel = button(doc, 'Cancel', 'quiet', () => this.cancel());
    controls.append(confirm, cancel);
    node.append(el(doc, 'p', null, action.words(person, key, n)), controls, error);
    if (key) host.append(node);
    else row.after(node);
    const change = { action, target, person, key, error, confirm };
    this.open = { node, opener, slot, ...(pending ?? { operation: crypto.randomUUID() }) };
    opener.setAttribute('aria-expanded', 'true');
    confirm.focus();
    if (pending) void this.commit(change, { check: true });
  }

  openAdd() {
    if (this.busy || this.add.disabled || this.link) return;
    this.close();
    const { doc } = this;
    const node = el(doc, 'form', 'team-card people-add');
    const input = el(doc, 'input');
    input.required = true;
    input.autocomplete = 'off';
    const lab = el(doc, 'label', null, 'Name');
    lab.append(input, el(doc, 'span', 'people-detail', 'As it shows on their messages and on Team.'));
    const error = el(doc, 'p', 'people-error');
    error.setAttribute('role', 'alert');
    const slot = 'people.register';
    const pending = this.pending.get(slot);
    if (pending) {
      input.value = pending.args.name;
      input.readOnly = true;
    }
    const confirm = button(doc, 'Add and make a setup link', 'primary');
    const cancel = button(doc, 'Cancel', 'quiet', () => this.cancel());
    const controls = el(doc, 'div', 'people-buttons');
    controls.append(confirm, cancel);
    node.append(el(doc, 'h2', 'team-card-name', 'Add a person'), lab, error, controls);
    confirm.type = 'submit';
    confirm.disabled = !pending;
    input.oninput = () => { confirm.disabled = !input.value.trim(); error.textContent = ''; };
    const change = { action: { kind: 'people.register' }, target: {}, input, error, confirm };
    node.onsubmit = event => {
      event.preventDefault();
      if (input.value.trim()) void this.commit(change);
    };
    this.list.prepend(node);
    this.open = { node, opener: this.add, slot, ...(pending ?? { operation: crypto.randomUUID() }) };
    this.add.setAttribute('aria-expanded', 'true');
    input.focus();
    if (pending) void this.commit(change, { check: true });
  }

  async commit(change, options) {
    if (this.busy || !this.open || !this.current()) return;
    this.busy = true;
    try { await this.submit(change, options); }
    finally { this.busy = false; }
  }

  async submit({ action, target, person, key, input, error, confirm }, { check = false } = {}) {
    const edit = this.open;
    const args = input ? { name: input.value.trim() } : action.args ?? {};
    if (edit.args && JSON.stringify(edit.args) !== JSON.stringify(args)) edit.operation = crypto.randomUUID();
    edit.args = args;
    confirm.disabled = true;
    if (input) input.readOnly = true;
    const checking = check || edit.unconfirmed;
    edit.label ??= confirm.textContent;
    if (checking) {
      this.previous.querySelector('.people-pending')?.remove();
      confirm.textContent = 'Check person';
    }
    error.className = 'people-detail';
    error.setAttribute('role', 'status');
    error.textContent = checking ? 'Checking the earlier change…' : '';
    let receipt;
    const previouslyUnconfirmed = edit.unconfirmed;
    edit.unconfirmed = true;
    // Keep only the command identity and a completion signal across Settings
    // visits. A one-time setup address never enters the session map.
    const previous = this.pending.get(edit.slot);
    const attempt = { args, operation: edit.operation, unconfirmed: true, finished: Promise.resolve() };
    this.pending.set(edit.slot, attempt);
    const current = () => this.current() && this.open === edit;
    try {
      const request = check
        ? previous.finished.then(() => current() && this.readReceipt(edit.operation))
        : this.send(action.kind, target, args, edit.operation);
      attempt.finished = Promise.resolve(request).then(() => {}, () => {});
      receipt = await request;
      const exact = receipt?.instance_id === this.instanceId && receipt.operation_id === edit.operation && receipt.kind === action.kind;
      if (!exact) throw Error('The change could not be confirmed. Try again.');
      if (receipt.status !== 'committed' || receipt.recorded !== true) {
        edit.unconfirmed = receipt.error?.code === 'REQUEST_UNCONFIRMED' || previouslyUnconfirmed && receipt.recorded !== true;
        if (receipt.recorded === true) edit.operation = crypto.randomUUID();
        throw Error(receipt.error?.message || 'The change could not be confirmed. Try again.');
      }
      edit.unconfirmed = false;
      attempt.notice = action.done ? action.done(person, key, receipt.result.sessions_ended)
        : 'A setup link was made. Make a new link if you missed it.';
      if (!current()) return;
    } catch (failure) {
      if (!edit.unconfirmed) attempt.notice = failure.message;
      if (current()) {
        confirm.textContent = edit.unconfirmed ? 'Check person' : edit.label;
        if (!edit.unconfirmed) {
          error.className = 'people-error';
          error.setAttribute('role', 'alert');
        }
        error.textContent = edit.unconfirmed ? checkPendingChange : failure.message;
        if (this.doc.activeElement === this.doc.body) input?.focus();
      }
      return;
    } finally {
      if (current()) {
        if (receipt?.status !== 'committed' || edit.unconfirmed) {
          confirm.disabled = false;
          if (input) input.readOnly = Boolean(edit.unconfirmed);
          if (!edit.unconfirmed && this.pending.get(edit.slot) === attempt) this.pending.delete(edit.slot);
        }
      }
    }
    const result = receipt.result;
    const id = result.person_id;
    this.notices.delete(id);
    if (input) {
      if (!this.people.some(person => person.id === id)) this.people.push({ ...result.person, keys: [], sessions: [] });
    }
    if (action.done) this.notices.set(id, attempt.notice);
    else this.link = { id, url: check ? null : result.setup_url, expires: result.expires_ms, added: Boolean(input) };
    error.textContent = 'Updating People…';
    await this.load({ focus: id });
    if (current()) {
      if (this.pending.get(edit.slot) === attempt) this.pending.delete(edit.slot);
      this.close();
    }
  }

  linkPanel(person) {
    const { doc } = this;
    const panel = el(doc, 'div', 'people-link-panel');
    const { url, expires } = this.link;
    const done = button(doc, 'Done', 'quiet people-link-dismiss', () => {
      this.link = null;
      this.paint(person.id);
    });
    const buttons = el(doc, 'div', 'people-buttons');
    panel.append(el(doc, 'p', 'people-link-title', `Setup link for ${actorName(person)}`));
    if (url) {
      const address = el(doc, 'code', 'people-link-address', url);
      const feedback = el(doc, 'p', 'people-detail');
      feedback.setAttribute('role', 'status');
      const copy = button(doc, 'Copy link', 'primary people-copy', async () => {
        try {
          if (!this.current() || !address.isConnected) return;
          await doc.defaultView.navigator.clipboard.writeText(url);
          feedback.textContent = '';
          copy.textContent = 'Copied ✓';
          setTimeout(() => { copy.textContent = 'Copy link'; }, 2000);
        } catch {
          const range = doc.createRange();
          range.selectNodeContents(address);
          const selection = doc.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          feedback.textContent = 'The link is selected. Copy it with your device’s Copy command.';
        }
      });
      buttons.append(copy);
      panel.append(address, buttons, el(doc, 'p', 'people-detail',
        `Shown once: after Done it can’t be shown again. It works once, until ${when(expires)}. Send it to ${actorName(person)} yourself.`), feedback);
    } else {
      panel.append(el(doc, 'p', 'people-detail', 'A setup link was made, but the link is unavailable. Choose Done, then New setup link to make another.'), buttons);
    }
    buttons.append(done);
    return panel;
  }

  leave() {
    this.epoch++;
    this.close();
    this.link = null;
    this.people = [];
    this.notices.clear();
    this.add.disabled = true;
    this.retry.hidden = true;
    this.summary.textContent = this.previous.textContent = this.feedback.textContent = '';
    this.list.replaceChildren();
  }
}

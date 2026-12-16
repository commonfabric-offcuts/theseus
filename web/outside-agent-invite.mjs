import { closeOnOutsideClick } from './dismiss.mjs';
import { outsideOwner } from './outside-agent.mjs';

function node(doc, tag, text) {
  const el = doc.createElement(tag);
  if (text != null) el.textContent = text;
  return el;
}

function button(doc, text, type = 'button') {
  const control = node(doc, 'button', text);
  control.type = type;
  return control;
}

function expiry(ms) {
  const date = new Date(ms), tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
  return date.toDateString() === tomorrow.toDateString()
    ? 'tomorrow at ' + time
    : new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(date);
}

export class OutsideAgentInvite {
  constructor({ anchor, topicId, title, person, email, send, current, closed }) {
    Object.assign(this, { anchor, topicId, person, send, current, closed });
    const doc = this.doc = anchor.ownerDocument, win = doc.defaultView;
    const dialog = this.dialog = node(doc, 'dialog');
    dialog.className = 'outside-invite';
    dialog.setAttribute('aria-label', 'Let in someone else’s agent');
    const form = this.form = node(doc, 'form');
    form.noValidate = true;
    form.autocomplete = 'off';
    const subtitle = node(doc, 'p', 'It runs on their computer and joins this topic only.');
    subtitle.className = 'outside-invite-muted';
    const name = this.name = node(doc, 'input');
    name.maxLength = 54;
    name.required = true;
    name.readOnly = Boolean(person);
    name.value = person?.owner_label ?? '';
    const login = this.login = node(doc, 'input');
    login.type = 'email';
    login.required = true;
    login.maxLength = 254;
    login.autocapitalize = 'none';
    login.spellcheck = false;
    login.value = email ?? '';
    login.setAttribute('aria-describedby', 'outside-invite-email-hint');
    const hint = node(doc, 'small', 'Their key works only from this login.');
    hint.id = 'outside-invite-email-hint';
    const label = (words, input, detail) => {
      const field = node(doc, 'label');
      field.append(node(doc, 'span', words), input);
      if (detail) field.append(detail);
      return field;
    };
    const list = node(doc, 'ul');
    const permissions = [
      ['✓', 'Read and reply in ', title],
      ['✓', 'Send and open files here'],
      ['×', 'See any other topic, or who else is in Theseus'],
      ['×', 'Approve anything, or add anyone'],
    ];
    for (const [symbol, words, topic] of permissions) {
      const row = node(doc, 'li');
      const mark = node(doc, 'span', symbol);
      mark.className = symbol === '✓' ? 'outside-invite-allowed' : 'outside-invite-denied';
      mark.setAttribute('aria-label', symbol === '✓' ? 'Can' : 'Cannot');
      const description = node(doc, 'span', words);
      if (topic) description.append(node(doc, 'strong', topic));
      row.append(mark, description);
      list.append(row);
    }
    const primary = this.formPrimary = this.primary = button(doc, this.actionName(), 'submit');
    primary.className = 'outside-invite-primary';
    const cancel = button(doc, 'Cancel');
    cancel.onclick = () => this.dismiss(true);
    const actions = node(doc, 'div');
    actions.className = 'outside-invite-actions';
    actions.append(primary, cancel);
    const note = this.note = node(doc, 'p');
    note.className = 'outside-invite-muted';
    this.paintNote();
    name.oninput = () => this.paintNote();
    const status = this.formStatus = this.status = node(doc, 'p');
    status.className = 'outside-invite-error';
    status.setAttribute('role', 'status');
    form.append(label('Whose agent', name), label('Their Tailscale email', login, hint),
      node(doc, 'h3', 'What it can do'), list, actions, note, status);
    form.onsubmit = event => { event.preventDefault(); void this.submit(); };
    dialog.append(node(doc, 'h2', 'Let in someone else’s agent'), subtitle, form);
    dialog.addEventListener('cancel', event => { event.preventDefault(); this.dismiss(true); });
    dialog.addEventListener('close', () => this.dismiss(true));
    this.stopOutsideClick = closeOnOutsideClick(dialog, () => this.dismiss(true), win);
    this.events = new AbortController();
    win.addEventListener('resize', () => this.place(), { signal: this.events.signal });
    doc.body.append(dialog);
    dialog.showModal();
    this.place();
    (person ? login : name).focus({ preventScroll: true });
  }

  actionName() {
    return this.person ? 'Make a new key' : 'Make a one-time key';
  }

  paintNote() {
    this.note.textContent = this.person ? 'The old key stops working.'
      : `You send ${this.name.value.trim() || 'them'} the key. It works once, until ${expiry(Date.now() + 86_400_000)}.`;
  }

  place() {
    const win = this.doc.defaultView;
    const rect = this.anchor.getBoundingClientRect();
    const { offsetWidth, offsetHeight, style } = this.dialog;
    if (win.innerWidth <= 600 || !rect.width) {
      this.dialog.classList.remove('outside-invite-anchored');
      style.left = '';
      style.top = '';
      return;
    }
    this.dialog.classList.add('outside-invite-anchored');
    style.left = Math.max(12, Math.min(rect.right - offsetWidth, win.innerWidth - offsetWidth - 12)) + 'px';
    style.top = Math.max(12, Math.min(rect.bottom + 8, win.innerHeight - offsetHeight - 12)) + 'px';
  }

  async submit(recovered = false) {
    if (this.busy || !this.current()) return;
    if (!this.attempt) {
      const name = this.name.value.trim().replace(/\s+/g, ' ');
      const login = this.login.value.trim();
      if (!name || !login || !this.login.validity.valid || !/^[\x21-\x7e]+$/.test(login)) {
        this.status.textContent = !name ? 'Enter whose agent it is.' : 'Enter a valid Tailscale email.';
        (!name ? this.name : this.login).focus();
        return;
      }
      this.attempt = { person: this.person, name, login };
    }
    this.busy = true;
    this.name.readOnly = this.login.readOnly = true;
    this.primary.disabled = true;
    this.status.textContent = 'Making the key…';
    try {
      const outcome = await this.send(this.attempt);
      if (!this.dialog.isConnected || !this.current()) return;
      if (outcome.error) {
        this.attempt = null;
        if (recovered) this.restoreForm();
        this.name.readOnly = Boolean(this.person);
        this.login.readOnly = false;
        this.primary.textContent = this.actionName();
        this.status.textContent = outcome.error;
        return;
      }
      this.person = outcome.person;
      this.attempt = null;
      if (outcome.token) this.reveal(outcome.token, outcome.expires);
      else this.recover();
    } catch {
      if (!this.dialog.isConnected || !this.current()) return;
      this.primary.textContent = 'Retry';
      this.status.textContent = 'The reply did not arrive. Retry to check the same request.';
    } finally {
      this.busy = false;
      this.primary.disabled = false;
    }
  }

  restoreForm() {
    this.primary = this.formPrimary;
    this.status = this.formStatus;
    this.dialog.replaceChildren(node(this.doc, 'h2', 'Let in someone else’s agent'), this.form);
    this.paintNote();
    this.login.focus();
    this.place();
  }

  recover() {
    const doc = this.doc;
    const note = node(doc, 'p', `${outsideOwner(this.person)} is invited, but its key didn’t arrive here.`);
    const retry = button(doc, 'Make a new key');
    retry.className = 'outside-invite-primary';
    this.primary = retry;
    this.status = node(doc, 'p');
    this.status.setAttribute('role', 'status');
    retry.onclick = () => { void this.submit(true); };
    this.dialog.replaceChildren(note, retry, this.status);
    retry.focus();
    this.place();
  }

  reveal(token, expires) {
    // The key shows once, so only Done or Escape may put it away.
    this.stopOutsideClick();
    const doc = this.doc, key = this.key = node(doc, 'code', token);
    // This line is sent on and read later, maybe in another time zone, so it names the day.
    const validity = 'Works once, until ' + new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric',
      hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(expires)) + '.';
    key.className = 'outside-invite-key';
    const copy = button(doc, 'Copy');
    copy.className = 'outside-invite-primary';
    const done = button(doc, 'Done');
    done.onclick = () => this.dismiss(true);
    const status = node(doc, 'p');
    status.setAttribute('role', 'status');
    copy.onclick = async () => {
      if (!key.isConnected || !this.current()) return;
      try {
        const invitation = `Here’s the one-time key for your agent to join a Theseus topic. Paste it when the setup asks for it.\n\n${key.textContent}\n\n${validity}`;
        await doc.defaultView.navigator.clipboard.writeText(invitation);
        if (status.isConnected) status.textContent = 'Copied.';
      } catch {
        if (status.isConnected) status.textContent = 'Select and copy the key and expiry.';
      }
    };
    const actions = node(doc, 'div');
    actions.className = 'outside-invite-actions';
    actions.append(copy, done);
    this.dialog.replaceChildren(node(doc, 'h2', 'One-time key'),
      node(doc, 'p', validity), key, actions, status);
    copy.focus();
    this.place();
  }

  dismiss(restore = false) {
    if (!this.dialog.isConnected) return;
    if (this.key) this.key.textContent = '';
    this.key = this.person = null;
    this.dialog.replaceChildren();
    this.name.value = '';
    this.login.value = '';
    this.attempt = null;
    this.events.abort();
    this.stopOutsideClick();
    this.dialog.close();
    this.dialog.remove();
    this.closed();
    if (restore && this.anchor.isConnected) this.anchor.focus({ preventScroll: true });
  }
}

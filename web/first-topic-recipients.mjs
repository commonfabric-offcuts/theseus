import { arrange } from './topic-navigation.mjs';

// The To row keeps only choices for this view. The shared editor still owns
// the writing, and its send saves the exact chosen recipients.
export class FirstTopicRecipients {
  constructor(doc, excluded, changed) {
    this.host = doc.createElement('div');
    this.host.className = 'first-message-to';
    const label = doc.createElement('span');
    label.textContent = 'To:';
    this.list = doc.createElement('div');
    this.list.className = 'first-message-recipients';
    this.list.setAttribute('role', 'group');
    this.list.setAttribute('aria-label', 'First message recipients');
    this.host.append(label, this.list);
    this.excluded = excluded;
    this.changed = changed;
    this.rows = [];
    this.buttons = new Map();
  }

  names() {
    return this.rows.filter(row => !this.excluded.has(row.id)).map(row => row.id);
  }

  paint(rows, locked) {
    this.rows = rows;
    const keys = new Set(rows.map(row => row.id));
    for (const id of this.buttons.keys()) if (!keys.has(id)) this.buttons.delete(id);
    const buttons = rows.map(({ id, name, color }) => {
      const doc = this.host.ownerDocument;
      let button = this.buttons.get(id);
      if (!button) {
        button = doc.createElement('button');
        button.type = 'button';
        const label = doc.createElement('span'), action = doc.createElement('span');
        action.setAttribute('aria-hidden', 'true');
        button.append(label, action);
        button.onclick = () => {
          if (this.excluded.has(id)) this.excluded.delete(id);
          else this.excluded.add(id);
          this.paint(this.rows, false);
          this.changed();
        };
        this.buttons.set(id, button);
      }
      const selected = !this.excluded.has(id);
      button.className = ['first-message-recipient', color].filter(Boolean).join(' ');
      if (button.firstChild.textContent !== name) button.firstChild.textContent = name;
      const mark = selected ? '×' : '+';
      if (button.lastChild.textContent !== mark) button.lastChild.textContent = mark;
      button.setAttribute('aria-label', selected ? `Leave ${name} out` : `Put ${name} back`);
      button.setAttribute('aria-pressed', String(selected));
      button.disabled = locked;
      return button;
    });
    arrange(this.list, buttons, this.host.ownerDocument.activeElement);
  }
}

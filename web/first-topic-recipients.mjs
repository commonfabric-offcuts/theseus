import { arrange } from './topic-navigation.mjs';

// The To row displays the shared draft's recipients and sends presses back
// to that draft's editor.
export class FirstTopicRecipients {
  constructor(doc, toggle) {
    this.host = doc.createElement('div');
    this.host.className = 'first-message-to';
    const label = doc.createElement('span');
    label.textContent = 'To:';
    this.list = doc.createElement('div');
    this.list.className = 'first-message-recipients';
    this.list.setAttribute('role', 'group');
    this.list.setAttribute('aria-label', 'First message recipients');
    this.host.append(label, this.list);
    this.toggle = toggle;
    this.buttons = new Map();
  }

  paint(rows, names, locked) {
    const included = new Set(names);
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
        button.onclick = () => this.toggle(id);
        this.buttons.set(id, button);
      }
      const selected = included.has(id);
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

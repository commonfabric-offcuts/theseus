// The rail opens an unmade page. Only the Notebook editor creates it.
export class NotebookCreate {
  constructor({ host, scope, start }) {
    const heading = host.localName === 'details' ? host.querySelector(':scope > summary') :
      host.querySelector('.rail-heading,.section-heading');
    const button = this.button = host.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'notebook-create notebook-window-create';
    button.textContent = '+ New page';
    this.open = opener => start(scope, { opener });
    button.onclick = event => {
      event.preventDefault();
      if (heading.localName === 'summary') heading.parentElement.open = true;
      this.open(button);
    };
    heading.append(button);
    this.available = true;
  }

  setAvailable(on) { this.available = on; this.button.hidden = !on; }
  remove() { this.setAvailable(false); this.button.remove(); }
}

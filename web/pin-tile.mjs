// A shared tile for the Pinned strip and Knowledge shelves. The caller owns
// the button's action, the contents of the icon and any additional caption.
export function pinTile(doc, button) {
  const span = className => {
    const element = doc.createElement('span');
    element.className = className;
    return element;
  };
  button.classList.add('topic-pin-open');
  const icon = span('topic-pin-icon');
  icon.setAttribute('aria-hidden', 'true');
  const name = span('topic-pin-name');
  const title = span('topic-pin-title');
  name.append(title);
  button.append(icon, name);
  return { icon, name, title };
}

// Both groups remember the reader's choice independently, even across
// desktop and sheet mounts. Storage can be unavailable in a private window.
export function foldHeading(doc, key, changed) {
  const heading = doc.createElement('h3'), toggle = doc.createElement('button');
  heading.className = 'for-you-group for-you-fold';
  toggle.type = 'button';
  heading.append(toggle);
  const view = { heading, toggle, folded: false };
  try { view.folded = doc.defaultView.localStorage.getItem(key) === 'folded'; } catch { /* Optional. */ }
  const paint = () => toggle.setAttribute('aria-expanded', String(!view.folded));
  paint();
  toggle.onclick = () => {
    view.folded = !view.folded;
    paint();
    try { doc.defaultView.localStorage.setItem(key, view.folded ? 'folded' : 'open'); } catch { /* This visit. */ }
    changed(view.folded);
  };
  return view;
}

import { returnInput, railLinkRing } from './pane-keys.mjs';

// An href invites the browser to display its URL over the rail. Keep the
// destination on the row for menus, keyboard shortcuts and auxiliary clicks.
// KeyTree owns the role and roving tab stop of the rows inside the outline.
export function railLink(row, href, tree = false) {
  if (!tree && row.dataset.href === undefined) {
    row.setAttribute('role', 'link');
    row.tabIndex = 0;
  }
  if (row.dataset.href !== href) row.dataset.href = href;
}

export const linkHref = row => row.dataset?.href ?? row.href;

// Handle the gestures the browser normally supplies for anchors. Plain
// clicks still belong to the row, including selection, Pencil and folding.
// Handle People buttons here too, before the page-wide writing shortcut.
export function railLinkGestures(doc, listen) {
  const input = returnInput(doc, listen);
  listen(doc, 'keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.key !== 'Enter' ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const row = event.target.closest?.('[data-href]');
    if (!row) return;
    if (row.matches?.('#rail [data-href]') && (input.keyboard === false || !railLinkRing(row, doc))) {
      // On pages without the feed capture listener, also block the native
      // Enter click of an unringed People button.
      if (row.matches('button')) event.preventDefault();
      return;
    }
    event.preventDefault();
    row.click();
  });
  const open = event => {
    if (event.defaultPrevented) return;
    const row = event.target.closest?.('[data-href]');
    const href = row?.dataset.href;
    if (!href || !(href.startsWith('?') || href === '/')) return;
    event.preventDefault();
    doc.defaultView.open(href, '_blank', 'noopener');
  };
  listen(doc, 'auxclick', event => { if (event.button === 1) open(event); });
  listen(doc, 'click', event => {
    if (event.button === 0 && !event.altKey && (event.metaKey || event.ctrlKey || event.shiftKey)
        && event.target.closest?.('a[data-href]')) open(event);
  });
}

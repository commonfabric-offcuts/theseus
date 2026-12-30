import { glyph } from './glyphs.mjs';

// Store only the viewer's choice. Temporarily hiding the rail or filtering
// out Trash must not overwrite it.
function preference(doc, storage, key, fallback) {
  let value = fallback;
  try { value = doc.defaultView?.[storage].getItem(key) ?? fallback; } catch { /* storage unavailable */ }
  return {
    get value() { return value; },
    set value(next) {
      value = next;
      try { doc.defaultView?.[storage].setItem(key, next); } catch { /* keep it for this page */ }
    },
  };
}

export function shelfFold(doc, name, icon, panel, changed) {
  const choice = preference(doc, 'sessionStorage', 'theseus-shelf-' + icon, 'closed');
  const button = doc.createElement('button'), count = doc.createElement('span');
  button.type = 'button';
  button.className = 'ol-footer-control shelf-' + icon + '-toggle';
  button.setAttribute('aria-label', name);
  button.setAttribute('aria-controls', panel.id);
  count.className = 'ol-footer-count archive-shelf-count';
  count.setAttribute('aria-hidden', 'true');
  button.append(glyph(icon, doc, 17), count);
  function paint() {
    panel.hidden = button.hidden || choice.value !== 'open';
    button.setAttribute('aria-expanded', String(!panel.hidden));
  }
  button.onkeydown = button.onblur = () => { delete button.dataset.pointerFocus; };
  button.onclick = event => {
    button.toggleAttribute('data-pointer-focus', event?.detail > 0);
    // A short list can otherwise clamp a scrolled rail back to the top
    // on collapse. Reserve only the visible space below the row.
    const rail = button.closest('#things'), shelf = button.closest('.archive-shelf');
    if (rail?.scrollTop > 0 && !panel.hidden) {
      const height = rail.getBoundingClientRect().bottom - shelf.getBoundingClientRect().top;
      shelf.style.minHeight = Math.ceil(height) + 'px';
    }
    choice.value = panel.hidden ? 'open' : 'closed';
    paint();
    const result = changed(!panel.hidden);
    // A reopened list can fill that space itself. Trash does so after
    // its read. Keep the reserve if a shorter sibling would still jump.
    if (rail && shelf.style.minHeight) {
      const release = () => {
        if (!rail.scrollTop || shelf.offsetHeight > parseFloat(shelf.style.minHeight)) shelf.style.removeProperty('min-height');
      };
      if (result?.finally) return result.finally(release);
      release();
    }
    return result;
  };
  paint();
  return { button, count,
    show(visible) { button.hidden = !visible; paint(); },
    close() { choice.value = 'closed'; paint(); },
  };
}

export const AUTO_LIST = 18;
const choices = [['auto', 'Auto'], ['grid', 'Grid'], ['list', 'List']];

export function archivedView(doc, head, changed, defaultView = () => 'auto') {
  const choice = preference(doc, 'localStorage', 'theseus-archive-view', null);
  const trigger = doc.createElement('button');
  trigger.className = 'ol-footer-control archive-view';
  trigger.type = 'button';
  trigger.textContent = '⋯';
  trigger.setAttribute('aria-label', 'Archived view');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  const menu = doc.createElement('div');
  menu.className = 'wh-heartbeat-menu archive-view-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Archived view');
  const label = doc.createElement('div');
  label.className = 'wh-label';
  label.textContent = 'View';
  menu.append(label);
  const buttons = choices.map(([value, name]) => {
    const item = doc.createElement('button');
    item.type = 'button';
    item.className = 'wh-cadence';
    item.tabIndex = -1;
    item.dataset.value = value;
    item.setAttribute('role', 'menuitemradio');
    const check = doc.createElement('span'), title = doc.createElement('span');
    check.className = 'wh-check';
    check.setAttribute('aria-hidden', 'true');
    title.textContent = name;
    if (value === 'auto') {
      const detail = doc.createElement('small');
      detail.textContent = `Grid up to ${AUTO_LIST}, List after`;
      title.append(detail);
    }
    item.append(check, title);
    item.onclick = () => {
      choice.value = value;
      close(true);
      changed(value);
    };
    menu.append(item);
    return item;
  });
  let listeners;
  function close(restoreFocus = false) {
    if (!listeners) return;
    listeners.abort();
    listeners = null;
    menu.remove();
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }
  function open(index) {
    if (listeners || trigger.hidden) return;
    listeners = new AbortController();
    trigger.setAttribute('aria-expanded', 'true');
    const selected = Math.max(0, choices.findIndex(([value]) => value === (choice.value ?? defaultView())));
    buttons.forEach((button, i) => {
      button.setAttribute('aria-checked', String(i === selected));
      button.firstElementChild.textContent = i === selected ? '✓' : '';
    });
    head.append(menu);
    const rail = (head.closest('#things') ?? doc.documentElement).getBoundingClientRect(), row = head.getBoundingClientRect();
    const below = rail.bottom - row.bottom, above = row.top - rail.top;
    menu.toggleAttribute('data-above', below < menu.offsetHeight + 4 && above > below);
    buttons[index ?? selected].focus({ preventScroll: true });
    const outside = event => {
      if (!trigger.contains(event.target) && !menu.contains(event.target)) close();
    };
    for (const type of ['pointerdown', 'focusin']) doc.addEventListener(type, outside, { capture: true, signal: listeners.signal });
  }
  trigger.onclick = () => listeners ? close(true) : open();
  trigger.onkeydown = event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    open(event.key === 'ArrowDown' ? 0 : buttons.length - 1);
  };
  menu.onkeydown = event => {
    const i = buttons.indexOf(doc.activeElement);
    const next = { ArrowDown: (i + 1) % buttons.length, ArrowUp: (i + buttons.length - 1) % buttons.length,
      Home: 0, End: buttons.length - 1 };
    if (event.key === 'Escape') close(true);
    else if (Object.hasOwn(next, event.key)) buttons[next[event.key]].focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  head.append(trigger);
  return { trigger, buttons, close, get mode() {
    return choices.some(([value]) => value === choice.value) ? choice.value : defaultView();
  } };
}

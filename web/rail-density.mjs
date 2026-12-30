// The side rail's density and width on this device (designer prototype; rail-dense.css).
// Settings shows the current spacing; the rail's right edge drags to a
// width, and a double click on it puts the width back. Both are kept in localStorage;
// with no storage they hold for the page.
import { glyph } from './glyphs.mjs';
import { desktopRailShortcut } from './pane-keys.mjs';
import { placeRailNotices } from './outcome-scope.mjs';

const SPACING = 'theseus-rail-spacing', ROOMY = 'theseus-rail-roomy', WIDTH = 'theseus-rail-width';
const HIDDEN = 'theseus-rail-hidden';
const choices = [
  ['compact', 'Compact', 'One line per outcome and topic'],
  ['regular', 'Regular', 'One line per row, in larger type'],
  ['roomy', 'Roomy', "Today's larger spacing"],
];
const MIN = 200, MAX = 480;
const root = document.documentElement;
const get = key => { try { return localStorage.getItem(key); } catch (_) { return null; } };
const set = (key, value) => { try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch (_) {} };

let spacing = get(SPACING);
if (!choices.some(([value]) => value === spacing)) spacing = get(ROOMY) === '1' ? 'roomy' : 'regular';
const applyDensity = () => {
  root.toggleAttribute('data-rail-roomy', spacing === 'roomy');
  root.toggleAttribute('data-rail-regular', spacing === 'regular');
};
applyDensity();

let hidden = get(HIDDEN) === '1';
const savedWidth = Number(get(WIDTH));
let width = Number.isFinite(savedWidth) && savedWidth > 0 ? Math.max(MIN, Math.min(MAX, Math.round(savedWidth))) : null;
const applyWidth = () => {
  // Reuse the dragged track in every layout, including the docked Notebook.
  // Collapsing never changes the width the person chose.
  const track = root.getAttribute('data-rail-collapsed') !== null ? 0 : width;
  if (track !== null) { root.style.setProperty('--rail-w', track + 'px'); root.setAttribute('data-rail-w', ''); }
  else { root.style.removeProperty('--rail-w'); root.removeAttribute('data-rail-w'); }
};
applyWidth();

function density() {
  const foot = document.querySelector('#settings-dialog') ?? document.querySelector('.rail-foot');
  if (!foot) return;
  const group = foot.querySelector('.rail-density') ?? document.createElement('span');
  group.className = 'rail-density'; group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'Rail spacing');
  group.setAttribute('aria-describedby', 'pref-density');
  const buttons = choices.map(([value, label, tip]) => {
    const existing = [...group.children].find(child => child.textContent === label);
    const button = existing ?? document.createElement('button');
    button.type = 'button'; button.dataset.value = value; button.textContent = label; button.setAttribute('aria-description', tip);
    button.onclick = () => { spacing = value; set(SPACING, spacing); applyDensity(); paint(); resizer(); };
    if (!existing) group.append(button);
    return [value, button];
  });
  const paint = () => { for (const [value, button] of buttons) button.setAttribute('aria-pressed', String(value === spacing)); };
  paint();
  if (!group.isConnected) (foot.querySelector('[data-pref=density]') ?? foot).append(group);
}

function resizer() {
  const rail = document.getElementById('rail'), layout = rail?.parentElement;
  if (!rail || !layout) return;
  const handle = layout.querySelector(':scope > .rail-resize') ?? document.createElement('div');
  handle.className = 'rail-resize'; handle.tabIndex = 0;
  handle.setAttribute('role', 'separator'); handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-label', 'Rail width');
  handle.setAttribute('aria-description', 'Drag to change the rail’s width. Double-click to reset.');
  const say = () => { handle.setAttribute('aria-valuenow', String(Math.round(rail.getBoundingClientRect().width))); handle.setAttribute('aria-valuemin', String(MIN)); handle.setAttribute('aria-valuemax', String(MAX)); };
  const to = px => { width = Math.max(MIN, Math.min(MAX, Math.round(px))); applyWidth(); say(); };
  handle.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault(); handle.setPointerCapture(event.pointerId);
    const left = rail.getBoundingClientRect().left;
    handle.dataset.dragging = ''; document.body.classList.add('rail-resizing');
    const move = e => { if (e.pointerId === event.pointerId) to(e.clientX - left); };
    const up = e => {
      if (e.pointerId !== event.pointerId) return;
      for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.removeEventListener(name, up);
      handle.removeEventListener('pointermove', move); delete handle.dataset.dragging; document.body.classList.remove('rail-resizing');
      set(WIDTH, width ? String(width) : null);
    };
    handle.addEventListener('pointermove', move);
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(name, up);
  };
  handle.ondblclick = () => { width = null; applyWidth(); set(WIDTH, null); say(); };
  handle.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault(); event.stopPropagation();
    to(rail.getBoundingClientRect().width + (event.key === 'ArrowRight' ? 16 : -16)); set(WIDTH, String(width));
  };
  if (!handle.isConnected) rail.after(handle); say();
}

// The brand is cloned across runs and the header is replaced. Reuse the
// cloned button when present and bind it for just this run, like the grip.
function desktopRail(outline) {
  const rail = document.getElementById('rail'), header = document.getElementById('main')?.querySelector('.topic-header');
  if (!rail || !header) return resizer();
  const brand = document.querySelector('.brand');
  const desktop = document.defaultView.matchMedia('(min-width: 761px) and (pointer: fine)');
  const mac = /Mac|iPhone|iPad/.test(document.defaultView.navigator.platform);
  const button = document.getElementById('desktop-rail-toggle') ?? document.createElement('button');
  button.type = 'button';
  button.id = 'desktop-rail-toggle';
  button.setAttribute('aria-controls', 'rail');
  button.setAttribute('aria-keyshortcuts', mac ? 'Meta+\\' : 'Control+\\');
  button.replaceChildren(glyph('left-rail', document, 20));
  const paint = () => {
    const wasCollapsed = root.hasAttribute('data-rail-collapsed');
    const collapse = desktop.matches && hidden;
    root.toggleAttribute('data-rail-collapsed', collapse);
    applyWidth();
    const pinned = collapse && document.querySelector('#main > .topic-header-bar[data-pinned]');
    if (!desktop.matches) button.remove();
    else if (!collapse) brand.prepend(button);
    // A denied wiki link hides the entire topic header. Keep its contents
    // hidden and offer the same way back just before it.
    else if (header.hidden) header.before(button);
    else (pinned || header).prepend(button);
    const label = collapse ? 'Show left rail' : 'Hide left rail';
    button.setAttribute('aria-expanded', String(!collapse));
    button.setAttribute('aria-label', label);
    button.dataset.tip = label + (mac ? ' ⌘\\' : ' Ctrl+\\');
    placeRailNotices(rail);
    resizer();
    if (wasCollapsed && !collapse) outline?.railShown();
  };
  let returnFocus;
  const toggle = event => {
    if (!desktop.matches || rail.hidden || rail.inert || header.closest('[inert]')) return;
    event.preventDefault();
    const at = document.activeElement;
    const moveFocus = event.type === 'click' || at === button || rail.contains(at) || at.matches('.rail-resize');
    if (!hidden) {
      if (outline) outline.savedScrollTop ??= rail.scrollTop;
      returnFocus = rail.contains(at) && at !== button ? at : null;
    }
    hidden = !hidden;
    set(HIDDEN, hidden ? '1' : null);
    paint();
    // The brand can be above the visible part of a long rail. Prefer the
    // original row, and let the browser reveal the button if it went away.
    if (moveFocus) {
      if (!hidden && rail.contains(returnFocus)) returnFocus.focus();
      if (hidden || !returnFocus || document.activeElement !== returnFocus) button.focus();
    }
    if (!hidden) returnFocus = null;
  };
  button.onclick = toggle;
  document.addEventListener('keydown', event => {
    if (desktopRailShortcut(event, mac)) toggle(event);
  });
  desktop.addEventListener('change', paint);
  paint();
  return paint;
}

//901 restores these controls from listener-free copies on each move.
export function railDensity(outline) { applyDensity(); density(); return desktopRail(outline); }

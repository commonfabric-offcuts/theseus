// The side rail's density and width on this device (designer prototype; rail-dense.css).
// Settings shows the current spacing; the rail's right edge drags to a
// width, and a double click on it puts the width back. Both are kept in localStorage;
// with no storage they hold for the page.
const SPACING = 'theseus-rail-spacing', ROOMY = 'theseus-rail-roomy', WIDTH = 'theseus-rail-width';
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

const savedWidth = Number(get(WIDTH));
let width = Number.isFinite(savedWidth) && savedWidth > 0 ? Math.max(MIN, Math.min(MAX, Math.round(savedWidth))) : null;
const applyWidth = () => {
  if (width) { root.style.setProperty('--rail-w', width + 'px'); root.setAttribute('data-rail-w', ''); }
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

//901 restores these controls from listener-free copies on each move.
export function railDensity() { applyDensity(); applyWidth(); density(); resizer(); }

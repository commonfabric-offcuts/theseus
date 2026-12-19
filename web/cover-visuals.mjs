// Keep the formatter's cells (including links and source positions) intact.
// A cover can retain any one of these parts across a revision.
import { inheritSourceSpan, markSourceDecoration } from './message-format.mjs';

const parts = new WeakMap();
const observers = new WeakMap();
const listening = new WeakSet();
const preview = 3;

function rowsFor(node, rows, priority = rows) {
  const part = { node, rows, priority, limit: Math.min(preview, rows.length), expanded: false };
  parts.set(node, part);
  return node;
}

export function shapeCoverTable(node, block, field) {
  if (block.kind !== 'table' || !block.rows.length) return;
  const headers = block.head.cells.map(cell => cell.text.trim());
  const rows = Array.from(node.querySelector('tbody').children);
  if (field === 'when' && headers.length > 1 && /^(Time|When)$/i.test(headers[0])) {
    node.dataset.coverShape = 'timeline';
    const events = [], upcoming = [];
    for (const [index, row] of rows.entries()) {
      if (/^next$/i.test(block.rows[index].cells[0].text.trim())) {
        row.dataset.event = 'next';
        upcoming.push(row);
      } else events.push(row);
    }
    if (events.length) events.at(-1).dataset.event = 'latest';
    rowsFor(node, rows, [...upcoming, ...events.reverse()]);
  } else if (field === 'what' && headers.includes('State')) {
    node.dataset.coverShape = 'status';
    const column = headers.indexOf('State');
    for (const [index, row] of rows.entries()) {
      const state = block.rows[index].cells[column]?.text.trim();
      if (!state) continue;
      const cell = row.children[column].querySelector('.md-cell');
      cell.classList.add('cover-state-pill');
      cell.dataset.state = state.toLowerCase();
    }
    rowsFor(node, rows);
  }
}

export const barsMarker = /[ \t]+\{bars(?: goal=([^}\s]+))?\}$/;
const reading = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:\s+(.+)|(%))?$/i;

export function drawBarTable(doc, node, block, rawGoal) {
  if (block.kind !== 'table' || block.head.cells.length !== 2 || !block.rows.length) return null;
  const goal = rawGoal === undefined ? null : Number(rawGoal);
  if (goal !== null && (!Number.isFinite(goal) || reading.exec(rawGoal)?.[1] !== rawGoal)) return null;
  const column = block.head.cells[1].text.trim();
  let unit = /\(([^()]+)\)$/.exec(column)?.[1].trim();
  const numbers = [];
  let low = Math.min(0, goal), high = Math.max(0, goal);
  for (const { cells } of block.rows) {
    if (cells.length !== 2 || !cells[0].text.trim()) return null;
    const parsed = reading.exec(cells[1].text.trim());
    if (!parsed || !Number.isFinite(Number(parsed[1]))) return null;
    const value = Number(parsed[1]);
    const suffix = parsed[2] || parsed[3];
    // Incompatible units do not share a scale. Keep the authored table.
    if (suffix && unit && suffix !== unit) return null;
    unit ||= suffix;
    numbers.push(value);
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  // Normalize before subtracting so opposite, very large values stay finite.
  const scale = Math.max(-low, high) || 1;
  const span = high / scale - low / scale || 1;
  const position = n => (n / scale - low / scale) / span * 100 + '%';
  const figure = doc.createElement('figure');
  figure.className = 'md-block cover-bar-figure';
  const chart = doc.createElement('ol');
  chart.className = 'cover-bars-chart';
  chart.dataset.coverShape = 'bars';
  chart.setAttribute('role', 'list');
  if (goal !== null) {
    chart.dataset.goal = rawGoal;
    chart.style.setProperty('--bar-goal', position(goal));
  }
  for (const [index, row] of Array.from(node.querySelector('tbody').children).entries()) {
    const item = inheritSourceSpan(doc.createElement('li'), row);
    item.className = 'cover-bar-column cover-bar-readout';
    const track = markSourceDecoration(doc.createElement('span'));
    track.className = 'cover-bar-track';
    track.setAttribute('aria-hidden', 'true');
    const bar = doc.createElement('span');
    bar.className = 'cover-bar-mark';
    const value = numbers[index];
    bar.style.setProperty('--bar-start', position(Math.min(0, value)));
    bar.style.setProperty('--bar-size', Math.abs(value / scale) / span * 100 + '%');
    if (goal !== null && value > goal) bar.dataset.overGoal = '';
    track.append(bar);
    item.append(row.children[0].querySelector('.md-cell'), track, row.children[1].querySelector('.md-cell'));
    chart.append(item);
  }
  const caption = doc.createElement('figcaption');
  const headers = node.querySelector('thead')?.querySelectorAll('.md-cell');
  if (headers) {
    const label = doc.createElement('span');
    label.append(headers[0], ' · ', headers[1]);
    caption.append(label);
  }
  if (goal !== null) {
    unit ||= '';
    const key = markSourceDecoration(doc.createElement('span'));
    key.className = 'cover-bar-goal';
    key.textContent = rawGoal + (unit && unit !== '%' ? ' ' : '') + unit + ' goal';
    caption.append(key);
  }
  figure.append(chart);
  if (headers || goal !== null) figure.append(caption);
  return rowsFor(figure, Array.from(chart.children));
}

function display(part) {
  const { rows, more, expanded, priority, limit } = part;
  const visible = new Set(expanded ? rows : priority.slice(0, limit));
  for (const row of rows) {
    row.hidden = !visible.has(row);
    // Evidence keeps its own disclosure state while its parent row is hidden.
    for (let detail = row.nextElementSibling; detail?.classList.contains('cover-evidence-row'); detail = detail.nextElementSibling)
      detail.toggleAttribute('data-cover-omitted', row.hidden);
  }
  more.hidden = rows.length <= limit;
  more.textContent = expanded ? 'Show less' : (rows.length - limit) + ' more ›';
  more.setAttribute('aria-expanded', String(expanded));
}

function fit(sheet, groups, win) {
  // Never hide the row someone just opened. Closed sections do not count.
  if (groups.some(group => group.expanded && group.node.getClientRects().length) ||
      [...sheet.querySelectorAll('.cover-evidence-row:not([hidden])')].some(row => row.getClientRects().length)) return;
  const fold = win.innerHeight;
  const box = sheet.getBoundingClientRect();
  if (win.innerWidth <= 640 && (box.bottom <= 0 || box.top >= fold)) return;
  sheet.querySelector('.cover-priority-strip')?.classList.remove('cover-priority-strip');
  sheet.querySelector('.cover-first-visual')?.classList.remove('cover-first-visual');
  sheet.querySelector('.cover-priority-action')?.classList.remove('cover-priority-action');
  for (const group of groups) {
    if (group.expanded || group.limit === Math.min(preview, group.rows.length)) continue;
    group.limit = Math.min(preview, group.rows.length);
    display(group);
  }
  if (win.innerWidth > 640) return;
  const action = [...sheet.querySelectorAll('.cover-reader-wait:not(.cover-wait-receipt), [data-cover-now], .cover-wait[data-wait-recorded=false], .cover-track-step[aria-current=step]')]
    .find(node => node.getClientRects().length);
  if (!action) return;
  // Measure the actual wrapped action after each reduction. Keep at least
  // one entry in each open preview, and never undo a deliberate expansion.
  let first;
  for (const group of groups.slice().reverse()) {
    if (action.getBoundingClientRect().bottom <= fold) break;
    if (!group.node.getClientRects().length ||
        group.node.getBoundingClientRect().top >= action.getBoundingClientRect().top) continue;
    first = group.node.closest('.cover-line');
    while (group.limit > 1 && action.getBoundingClientRect().bottom > fold) {
      group.limit--;
      display(group);
    }
  }
  const line = action.closest('.cover-line');
  if (!first || !line || action.getBoundingClientRect().bottom <= fold) return;
  if (first !== line) {
    line.classList.add('cover-priority-action');
    first.classList.add('cover-first-visual');
  }
  if (action.getBoundingClientRect().bottom > fold)
    action.closest('.cover-slot-strip,.cover-track')?.classList.add('cover-priority-strip');
}

export function prepareCoverVisuals(doc, sheet) {
  const previous = observers.get(sheet);
  previous?.observer.disconnect();
  previous?.visibility?.disconnect();
  observers.delete(sheet);
  const groups = [];
  for (const node of sheet.querySelectorAll('[data-cover-shape],.cover-bar-figure')) {
    const part = parts.get(node);
    if (!part) continue;
    groups.push(part);
    if (part.more || part.rows.length < 2) continue;
    const more = part.more = markSourceDecoration(doc.createElement('button'));
    more.type = 'button';
    more.className = 'cover-visual-more';
    more.onclick = event => {
      event.stopPropagation();
      part.expanded = !part.expanded;
      display(part);
    };
    more.onkeydown = event => event.stopPropagation();
    node.parentNode.insertBefore(more, node.nextSibling);
    display(part);
  }
  const win = doc.defaultView;
  if (!groups.length || !win?.ResizeObserver) return;
  // A height-only viewport change can move the fold without resizing a row.
  // Look up mounted sheets on demand so the window never retains old covers.
  if (!listening.has(win)) {
    listening.add(win);
    win.addEventListener('resize', () => {
      for (const cover of doc.querySelectorAll('.dossier-cover')) observers.get(cover)?.schedule();
    });
  }
  let frame, enteringAt;
  const schedule = () => {
    if (frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = null;
      if (observers.get(sheet)?.observer !== observer || !sheet.isConnected) return;
      // Let the swipe settle before fitting a preview that just entered view.
      if (enteringAt !== undefined) {
        const top = sheet.getBoundingClientRect().top;
        if (top !== enteringAt) {
          enteringAt = top;
          return schedule();
        }
        enteringAt = undefined;
      }
      fit(sheet, groups, win);
    });
  };
  const observer = new win.ResizeObserver(schedule);
  // A mounted cover can enter at a different height on each visit without
  // resizing. A positive threshold also catches movement past edge contact.
  const visibility = win.IntersectionObserver && new win.IntersectionObserver(entries => {
    const entry = entries.at(-1);
    if (win.innerWidth > 640 || !entry.isIntersecting) {
      enteringAt = undefined;
      return;
    }
    enteringAt = entry.boundingClientRect.top;
    schedule();
  }, { threshold: [0, 0.001] });
  observers.set(sheet, { observer, visibility, schedule });
  visibility?.observe(sheet);
  observer.observe(sheet);
  for (const { node } of groups) observer.observe(node);
}

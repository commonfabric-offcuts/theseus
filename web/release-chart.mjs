const NS = 'http://www.w3.org/2000/svg';
const MAX_RELEASES = 40;
const MAX_SOURCE = 32000;
const HEIGHT = 166, TOP = 18, BOTTOM = 130, LEFT = 36, SLOT = 44;
const minutes = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const liveTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const objectWith = (value, keys) => value !== null && typeof value === 'object' &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const id = value => Number.isSafeInteger(value) && value >= 1;
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
const duration = value => value === null || Number.isFinite(value) && value >= 0;
const positive = value => Number.isFinite(value) && value > 0;

export function parseReleaseChart(source) {
  if (source.length > MAX_SOURCE) return null;
  let data;
  try { data = JSON.parse(source); } catch { return null; }
  if (!objectWith(data, ['version', 'kind', 'gap_cap_minutes', 'lead_cap_minutes', 'releases']) ||
      data.version !== 1 || data.kind !== 'dev_releases' || !positive(data.gap_cap_minutes) ||
      !positive(data.lead_cap_minutes) || !Array.isArray(data.releases) ||
      !data.releases.length || data.releases.length > MAX_RELEASES) return null;
  const releases = new Set();
  let lastTime = 0;
  for (const row of data.releases) {
    if (!objectWith(row, ['release', 'deployed_ms', 'gap_minutes', 'median_10_minutes', 'lead_minutes', 'items']) ||
        !id(row.release) || releases.has(row.release) || !timestamp(row.deployed_ms) || row.deployed_ms < lastTime ||
        !duration(row.gap_minutes) || !duration(row.median_10_minutes) || !duration(row.lead_minutes) ||
        !Array.isArray(row.items) || !row.items.every(item =>
          objectWith(item, ['number', 'title', 'first_build_ms']) && id(item.number) &&
          typeof item.title === 'string' && item.title.trim() && [...item.title].length <= 500 &&
          (item.first_build_ms === null || timestamp(item.first_build_ms) && item.first_build_ms <= row.deployed_ms))) return null;
    releases.add(row.release);
    lastTime = row.deployed_ms;
  }
  return data;
}

function svg(doc, name, attrs, text) {
  const node = doc.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

const inMinutes = value => value === null ? 'unavailable' : `${minutes.format(value)} min`;
function releaseLabel(row) {
  const items = row.items.map(item => `#${item.number} ${item.title}`).join(' · ');
  return `Release ${row.release} · Live ${liveTime.format(row.deployed_ms)} · Since previous release ${inMinutes(row.gap_minutes)} · Lead time ${inMinutes(row.lead_minutes)} · ${items || 'No pipeline items'}`;
}

function trackMark(chart, readout) {
  const mark = node => node?.closest?.('[data-release]');
  let hovered = null, focused = null, chosen = null;
  const show = () => { readout.textContent = (hovered ?? focused ?? chosen)?.getAttribute('aria-label') ?? ''; };
  chart.addEventListener('pointerover', event => { hovered = mark(event.target); show(); });
  chart.addEventListener('pointerleave', () => { hovered = null; show(); });
  chart.addEventListener('focusin', event => { hovered = null; focused = mark(event.target); show(); });
  chart.addEventListener('focusout', event => { focused = mark(event.relatedTarget); show(); });
  chart.addEventListener('click', event => {
    const target = mark(event.target);
    if (!target) return;
    chosen = target;
    target.focus({ preventScroll: true });
    show();
  });
  chart.addEventListener('keydown', event => {
    const target = mark(event.target);
    if (!target || event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    hovered = null;
    chosen = target;
    show();
  });
}

function plot(doc, rows, labels, title, field, cap, rolling) {
  const right = LEFT + rows.length * SLOT;
  const width = right + LEFT;
  const y = value => BOTTOM - Math.min(value / cap, 1) * (BOTTOM - TOP);
  const chart = svg(doc, 'svg', { class: 'chart', width, height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}`,
    role: 'group', 'aria-label': title });
  for (const tick of [0, cap / 2, cap]) {
    const level = y(tick), label = minutes.format(tick);
    chart.append(svg(doc, 'line', { class: tick ? 'chart-grid' : 'chart-axis', x1: LEFT, x2: right, y1: level, y2: level }),
      svg(doc, 'text', { class: 'chart-tick', x: LEFT - 4, y: level + 3, 'text-anchor': 'end' }, label),
      svg(doc, 'text', { class: 'chart-tick', x: right + 4, y: level + 3, 'text-anchor': 'start', 'aria-hidden': 'true' }, label));
  }
  const cx = index => LEFT + (index + 0.5) * SLOT;
  rows.forEach((row, index) => {
    const x = cx(index), value = row[field];
    const point = svg(doc, 'g', { class: 'release-chart-stop', 'data-release': row.release,
      role: 'button', tabindex: 0, 'aria-label': labels[index] });
    point.append(svg(doc, 'rect', { class: 'release-chart-hit', x: x - SLOT / 2, y: TOP, width: SLOT, height: HEIGHT - TOP }));
    if (value === null) {
      point.append(svg(doc, 'text', { class: 'chart-label', x, y: BOTTOM - 5, 'text-anchor': 'middle' }, '—'));
    } else {
      point.append(svg(doc, 'rect', { class: `chart-mark ${rolling ? 's1' : 's2'}`, x: x - 11,
        y: Math.min(BOTTOM - 1, y(value)), width: 22, height: Math.max(1, BOTTOM - y(value)), 'data-value': value }));
      if (value > cap) point.append(svg(doc, 'text', { class: 'chart-value', x, y: TOP - 5, 'text-anchor': 'middle' },
        minutes.format(value)));
    }
    point.append(svg(doc, 'text', { class: 'chart-label', x, y: BOTTOM + 13, 'text-anchor': 'middle' }, String(row.release)),
      svg(doc, 'text', { class: 'chart-label muted', x, y: BOTTOM + 26, 'text-anchor': 'middle' }, clock.format(row.deployed_ms)));
    chart.append(point);
  });
  if (rolling) {
    let path = '', drawing = false;
    rows.forEach(({ median_10_minutes: value }, index) => {
      if (value === null) { drawing = false; return; }
      path += `${drawing ? 'L' : 'M'}${cx(index)} ${y(value)}`;
      drawing = true;
    });
    chart.append(svg(doc, 'path', { class: 'release-chart-median', d: path, 'aria-hidden': 'true' }));
  }
  return chart;
}

export function releaseChart(source, doc) {
  const data = parseReleaseChart(source);
  const wrapper = doc.createElement('span');
  wrapper.className = 'dev-release-charts';
  if (!data) {
    wrapper.classList.add('muted');
    wrapper.setAttribute('role', 'note');
    wrapper.textContent = 'This Dev release chart has invalid data.';
    return wrapper;
  }
  const labels = data.releases.map(releaseLabel);
  const scrollers = [];
  for (const [title, field, cap, rolling] of [
    ['Minutes between releases', 'gap_minutes', data.gap_cap_minutes, true],
    ['Lead time per release (minutes)', 'lead_minutes', data.lead_cap_minutes, false],
  ]) {
    const card = doc.createElement('figure');
    card.className = 'chart-card';
    const heading = doc.createElement('figcaption');
    heading.textContent = title;
    const scroller = doc.createElement('div');
    scroller.className = 'release-chart-scroll';
    scrollers.push(scroller);
    const chart = plot(doc, data.releases, labels, title, field, cap, rolling);
    scroller.append(chart);
    const readoutArea = doc.createElement('div');
    readoutArea.className = 'release-chart-readout';
    readoutArea.setAttribute('aria-hidden', 'true');
    const labelSpace = doc.createElement('div');
    labelSpace.className = 'release-chart-label-space';
    for (const label of labels) {
      const line = doc.createElement('span');
      line.textContent = label;
      labelSpace.append(line);
    }
    const readout = doc.createElement('p');
    readout.className = 'chart-readout';
    readoutArea.append(labelSpace, readout);
    trackMark(chart, readout);
    card.append(heading, scroller);
    if (rolling) {
      const legend = doc.createElement('span');
      legend.className = 'release-chart-key';
      legend.textContent = 'Rolling median, 10 releases';
      card.append(legend);
    }
    card.append(readoutArea);
    wrapper.append(card);
  }
  const [gap, lead] = scrollers;
  for (const [source, destination] of [[gap, lead], [lead, gap]]) {
    source.addEventListener('scroll', () => {
      if (destination.scrollLeft !== source.scrollLeft) destination.scrollLeft = source.scrollLeft;
    });
  }
  return wrapper;
}

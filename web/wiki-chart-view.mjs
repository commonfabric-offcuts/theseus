import { styleUrl } from './page-modules.mjs';
const styled = new WeakMap();
const states = new WeakMap();
const svgNS = 'http://www.w3.org/2000/svg';
const formatDate = options => new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' });
const dates = {
  day: formatDate({ dateStyle: 'long' }),
  month: formatDate({ month: 'long', year: 'numeric' }),
  monthOnly: formatDate({ month: 'long' }),
  shortMonth: formatDate({ month: 'short' }),
  shortDay: formatDate({ month: 'short', day: 'numeric' }),
  shortDayWithYear: formatDate({ month: 'short', day: 'numeric', year: 'numeric' }),
};
const axisNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 3 });
const currency = /^[\p{Sc}]$/u;
const day = 86_400_000;
export const chartPageSize = 100;
const plotLimit = 500;

export function beforeViewPaint(doc) {
  if (styled.has(doc)) return styled.get(doc);
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = styleUrl(doc, './wiki-chart-view.css', import.meta.url);
  const ready = new Promise((resolve, reject) => {
    link.onload = resolve;
    link.onerror = () => {
      link.remove();
      styled.delete(doc);
      reject(Error('Couldn’t load the Wiki chart.'));
    };
  });
  styled.set(doc, ready);
  doc.head.append(link);
  return ready;
}

// Core refuses the whole projection when it encounters a value it cannot chart.
export async function readChartRefusal(read, args, refusal, current) {
  const { cursor, ...firstPage } = args;
  const answer = await read('knowledge_page_view', { ...firstPage, settings_only: true });
  if (!current()) return answer;
  if (answer.view?.kind !== 'chart') return read('knowledge_page_view', firstPage);
  const id = /^Fact ([\w-]+) \(/.exec(refusal.message)?.[1];
  if (!id || answer.page_id !== args.page_id || answer.section !== args.section) {
    return { ...answer, chartProblem: {} };
  }
  try {
    const { fact } = await read('knowledge_fact', { fact_id: id });
    if (fact.fact_id === id) {
      const { fact_id, subject, state } = fact;
      return { ...answer, chartProblem: { fact_id, subject, state } };
    }
  } catch (error) {
    if (error.details?.error?.code !== 'FORBIDDEN') throw error;
  }
  return { ...answer, chartProblem: {} };
}

// A line and its endpoint title are meaningful only once the entire series is
// available. For larger series, keep the requested pages of the ordinary table.
export async function readWholeChart(first, readPage, current, wantedPages = 1, retried = false) {
  const pages = [first];
  let count = first.items.length, next = first.next_cursor;
  while (next && current() && (count < plotLimit || pages.length < wantedPages)) {
    let page;
    try {
      page = await readPage(next);
    } catch (error) {
      if (!current() || retried || error.details?.error?.code !== 'REVISION_CONFLICT') throw error;
      const latest = await readPage(null);
      if (!current() || latest.view?.kind !== 'chart' || latest.chartProblem) return latest;
      return readWholeChart(latest, readPage, current, 1, true);
    }
    if (!current()) return first;
    if (page.chartProblem || page.view?.view_revision !== first.view.view_revision) return page;
    pages.push(page);
    count += page.items.length;
    next = page.next_cursor;
  }
  const shown = next || count > plotLimit ? pages.slice(0, wantedPages) : pages;
  return {
    ...first, items: shown.flatMap(page => page.items), next_cursor: shown.at(-1).next_cursor,
    chartPages: next || count > plotLimit ? shown.length : 1,
  };
}

function node(doc, tag, text = '', className = '') {
  const el = doc.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function svg(doc, tag, attrs) {
  const el = doc.createElementNS(svgNS, tag);
  for (const [attr, value] of Object.entries(attrs)) el.setAttribute(attr, value);
  return el;
}

function button(doc, text, action, factId) {
  const el = node(doc, 'button', text, 'wiki-chart-action');
  el.type = 'button';
  el.onclick = action;
  if (factId) el.dataset.factId = factId;
  return el;
}

function valueOf(point) {
  return point.value.trim().replace(/^-/, '−');
}

function yearOf(ms) {
  return new Date(ms).getUTCFullYear();
}

function monthIndex(ms) {
  return yearOf(ms) * 12 + new Date(ms).getUTCMonth();
}

function titleOf(points) {
  const stated = points.filter(point => !point.proposed);
  if (!stated.length) return 'Worked-out values';
  const first = stated[0], last = stated.at(-1);
  if (first === last) return valueOf(first) + ' on ' + dates.day.format(first.date_ms);
  const format = dates.month.format(first.date_ms) === dates.month.format(last.date_ms) ? dates.day : dates.month;
  const on = format === dates.day ? ' on ' : ' in ';
  return 'From ' + valueOf(first) + on + format.format(first.date_ms) +
    ' to ' + valueOf(last) + on + format.format(last.date_ms);
}

function verticalScale(points) {
  let low = 0, high = 0;
  for (const { amount } of points) {
    low = Math.min(low, amount);
    high = Math.max(high, amount);
  }
  // Work near unit scale, including when opposite extremes cannot be added as numbers.
  const magnitude = Math.max(-323, Math.floor(Math.log10(Math.max(-low, high) || 1)));
  const factor = 10 ** magnitude;
  low /= factor;
  high /= factor;
  const ideal = (high - low) / 4 || .25;
  const decade = 10 ** Math.floor(Math.log10(ideal));
  const step = [1, 2, 2.5, 5, 10].map(n => n * decade).find(n => n >= ideal);
  let start = Math.floor(low / step), end = Math.ceil(high / step);
  // Rounding around zero can add a sixth mark. Widen the interval in that case.
  const interval = end - start > 4 ? step * 2 : step;
  start = Math.floor(low / interval);
  end = Math.ceil(high / interval);
  if (end - start < 3) {
    if (high || !low) end = start + 3;
    else start = end - 3;
  }
  const position = scaled => (end - scaled / interval) * 100 / (end - start);
  const ticks = Array.from({ length: end - start + 1 }, (_, i) => {
    const multiple = end - i;
    return { zero: multiple === 0, scaled: multiple * interval, y: i * 100 / (end - start) };
  });
  return { ticks, magnitude, y: amount => position(amount / factor) };
}

function tickValue({ scaled, zero }, magnitude, unit) {
  const n = scaled * 10 ** magnitude;
  let text;
  if (zero) text = '0';
  else if (Number.isFinite(n) && Math.abs(n) >= .01 && Math.abs(n) < 1e12) text = axisNumber.format(Math.abs(n));
  else {
    const exponent = Math.floor(Math.log10(Math.abs(scaled)));
    const mantissa = Math.abs(scaled) / 10 ** exponent;
    text = axisNumber.format(mantissa) + 'e' + (magnitude + exponent);
  }
  const sign = scaled < 0 ? '−' : '';
  if (currency.test(unit)) return sign + unit + text;
  return sign + text + (unit === '%' || !unit ? unit : ' ' + unit);
}

function renderTable(doc, items, openPoint, addSources) {
  const table = node(doc, 'table', '', 'wiki-chart-table');
  const heading = table.createTHead().insertRow();
  for (const name of ['Date', 'Value', 'Source']) {
    const header = node(doc, 'th', name);
    header.scope = 'col';
    heading.append(header);
  }
  const body = table.createTBody();
  for (const point of items) {
    const row = body.insertRow();
    const date = new Date(point.date_ms);
    const dateCell = row.insertCell();
    if (Number.isFinite(date.getTime())) {
      const time = node(doc, 'time', dates.day.format(date));
      time.dateTime = date.toISOString();
      dateCell.append(time);
    } else dateCell.textContent = 'Date unavailable';
    const value = button(doc, valueOf(point), () => openPoint(point, value), point.fact_id);
    row.insertCell().append(value);
    if (point.proposed) value.after(node(doc, 'small', 'Worked out'));
    const source = row.insertCell();
    if (point.sources.length) {
      const links = node(doc, 'div', '', 'wiki-timeline-sources');
      source.append(links);
      addSources(links, point.sources);
    } else source.textContent = '—';
  }
  return table;
}

function place(element, x, y) {
  if (x != null) element.style.left = x + '%';
  if (y != null) element.style.top = y + '%';
  return element;
}

// Clear the line across the width that the endpoint label can occupy.
function endpointLabel(doc, positions, last) {
  const endpoint = last ? positions.at(-1) : positions[0];
  const edge = endpoint.x + (last ? -46 : 46);
  const nearby = positions.filter(({ x }) => last ? x >= edge : x <= edge);
  const right = positions.findIndex(({ x }) => x > edge);
  if (right > 0) {
    const a = positions[right - 1], b = positions[right];
    nearby.push({ y: a.y + (b.y - a.y) * (edge - a.x) / (b.x - a.x) });
  }
  const top = Math.min(...nearby.map(({ y }) => y));
  const bottom = Math.max(...nearby.map(({ y }) => y));
  const labelsMayMeet = positions.at(-1).x - positions[0].x < 92;
  const above = labelsMayMeet ? !last : endpoint.y - top <= bottom - endpoint.y;
  const label = node(doc, 'span', valueOf(endpoint.point), 'wiki-chart-value');
  label.toggleAttribute('data-end', last);
  label.toggleAttribute('data-above', above);
  if (last) label.style.right = 100 - endpoint.x + '%';
  return place(label, last ? null : endpoint.x, above ? top : bottom);
}

function calendarRange(first, last) {
  if (last - first < 62 * day) {
    const start = Math.ceil(first / day) * day;
    return { first, last, unit: 'day', ticks(limit) {
      const span = (last - start) / day;
      if (span < 1) return [span < 0 ? first : start];
      // A day label includes a month and the first label includes a year.
      const usual = [1, 2, 3, 7, 14, 21, 28, 42, 56].find(days => Math.floor(span / days) < limit);
      const step = Math.min(usual, Math.floor(span));
      return Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => start + i * step * day);
    } };
  }
  const byYear = monthIndex(last) - monthIndex(first) >= 36;
  const start = byYear ? yearOf(first) : monthIndex(first);
  const end = byYear ? yearOf(last) : monthIndex(last);
  const periodStart = byYear ? index => Date.UTC(index, 0, 1)
    : index => Date.UTC(Math.floor(index / 12), index % 12, 1);
  const next = index => periodStart(index + 1) || 8.64e15;
  return { first: periodStart(start), last: next(end) - 1, unit: byYear ? 'year' : 'month', ticks(limit) {
    const span = end - start;
    const steps = byYear ? [1, 2, 3, 5, 10] : [1, 2, 3, 6, 12];
    const largest = steps.at(-1);
    const step = steps.find(count => Math.floor(span / count) < limit) ??
      largest * Math.ceil((span + 1) / (largest * limit));
    return Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => {
      const index = start + i * step;
      return (periodStart(index) + next(index)) / 2;
    });
  } };
}

function calendarAxis(doc, range, xAt, limit, compact) {
  const axis = node(doc, 'div', '', 'wiki-chart-dates');
  axis.toggleAttribute('data-compact', compact);
  const dayAxis = range.unit === 'day';
  const ticks = range.ticks(dayAxis ? (compact ? 2 : 3) : limit);
  for (const [i, date] of ticks.entries()) {
    const year = yearOf(date);
    const showYear = i === 0 || (dayAxis ? year !== yearOf(ticks[i - 1]) : new Date(date).getUTCMonth() === 0);
    const label = range.unit === 'year' ? String(year)
      : dayAxis ? (showYear ? dates.shortDayWithYear : dates.shortDay).format(date)
      : dates.shortMonth.format(date) + (showYear ? ' ' + year : '');
    const position = xAt(date);
    const mark = node(doc, 'span', label);
    mark.dataset.date = new Date(date).toISOString();
    if (range.unit === 'day' && position < 12) mark.classList.add('wiki-chart-date-start');
    if (range.unit === 'day' && position > 94) mark.classList.add('wiki-chart-date-end');
    axis.append(place(mark, position, null));
  }
  return axis;
}

// Four distinct UTC dates give at least three positive steps for the lower median.
function stretchBreaks(points) {
  const days = points.map(({ date_ms }) => Math.floor(date_ms / day));
  const steps = days.slice(1).map((date, index) => date - days[index]);
  const positive = steps.filter(step => step > 0).sort((a, b) => a - b);
  if (positive.length < 3) return [];
  const limit = positive[Math.floor((positive.length - 1) / 2)] * 2.5;
  return steps.flatMap((step, index) => step > limit ? [index + 1] : []);
}

function monthStart(ms, offset) {
  const date = new Date(ms);
  date.setUTCHours(0, 0, 0, 0);
  return date.setUTCMonth(date.getUTCMonth() + offset, 1);
}

function unrecordedWords(points, breaks) {
  if (!breaks.length) return '';
  if (breaks.length > 1) return `. Nothing recorded in ${breaks.length} stretches`;
  const index = breaks[0];
  const before = points[index - 1].date_ms, after = points[index].date_ms;
  const emptyMonths = monthIndex(after) - monthIndex(before) - 1;
  if (emptyMonths <= 0) return `. Nothing recorded between ${dates.day.format(before)} and ${dates.day.format(after)}`;
  const first = monthStart(before, 1), last = monthStart(after, -1);
  if (emptyMonths === 1) return `. Nothing recorded in ${dates.month.format(first)}`;
  const firstFormat = yearOf(first) === yearOf(last) ? dates.monthOnly : dates.month;
  return `. Nothing recorded from ${firstFormat.format(first)} to ${dates.month.format(last)}`;
}

function renderPlot(doc, points, breaks, unit, state, openPoint) {
  const range = calendarRange(points[0].date_ms, points.at(-1).date_ms);
  const { first, last } = range;
  const scale = verticalScale(points);
  const xAt = date => first === last ? 50 : (date - first) * 100 / (last - first);
  const positions = points.map(point => ({ point, x: xAt(point.date_ms), y: scale.y(point.amount) }));
  const figure = node(doc, 'div', '', 'wiki-chart-figure');
  const plane = node(doc, 'div', '', 'wiki-chart-plane');
  plane.setAttribute('aria-hidden', 'true');
  const grid = svg(doc, 'svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none' });
  const axis = node(doc, 'div', '', 'wiki-chart-axis');
  for (const tick of scale.ticks) {
    const attrs = { x1: 0, x2: 100, y1: tick.y, y2: tick.y, 'vector-effect': 'non-scaling-stroke' };
    grid.append(svg(doc, 'line', tick.zero ? { ...attrs, class: 'wiki-chart-zero' } : attrs));
    axis.append(node(doc, 'span', tickValue(tick, scale.magnitude, unit)));
  }
  const dots = positions.map(({ point, x, y }) => {
    const dot = node(doc, 'span', '', 'wiki-chart-dot');
    dot.toggleAttribute('data-proposed', point.proposed);
    return place(dot, x, y);
  });
  let start = 0;
  for (const end of [...breaks, positions.length]) {
    if (end - start === 1) dots[start].setAttribute('data-singleton', '');
    else {
      const coordinates = positions.slice(start, end).map(({ x, y }) => x + ',' + y).join(' ');
      grid.append(svg(doc, 'polyline', { points: coordinates, 'vector-effect': 'non-scaling-stroke' }));
    }
    start = end;
  }
  plane.append(grid);
  // Crowded dots would hide the line. Keep the dots that mark ends or have no line, and the worked-out and chosen points.
  plane.toggleAttribute('data-many', points.length > 24);
  plane.toggleAttribute('data-crowded', points.length > 48);
  dots[0].toggleAttribute('data-end', true);
  dots.at(-1).toggleAttribute('data-end', true);
  plane.append(...dots, endpointLabel(doc, positions, false), endpointLabel(doc, positions, true));
  plane.append(calendarAxis(doc, range, xAt, 5, false), calendarAxis(doc, range, xAt, 4, true));
  const detail = node(doc, 'p', '', 'wiki-chart-point');
  detail.setAttribute('role', 'status');
  const activation = node(doc, 'button', '', 'wiki-chart-activate');
  activation.type = 'button';
  activation.setAttribute('aria-label', 'Chart points. Use left and right arrows to choose a point, then Enter to open it.');
  let index = -1;
  function select(next, announce = true) {
    if (index === next && detail.textContent) return;
    dots[index]?.removeAttribute('data-active');
    index = next;
    const point = points[index];
    activation.dataset.factId = point.fact_id;
    if (announce) {
      state.factId = point.fact_id;
      dots[index].setAttribute('data-active', '');
      detail.textContent = dates.day.format(point.date_ms) + ' · ' + valueOf(point) +
        (point.proposed ? ' · Worked out' : '');
    }
  }
  function selectPointer(event) {
    const rect = plane.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width * 100;
    const y = (event.clientY - rect.top) / rect.height * 100;
    let closest = 0;
    for (let i = 1; i < positions.length; i++) {
      const a = positions[closest], b = positions[i];
      const distance = Math.abs(x - b.x) - Math.abs(x - a.x);
      if (distance < 0 || distance === 0 && Math.abs(y - b.y) < Math.abs(y - a.y)) closest = i;
    }
    select(closest);
  }
  select(Math.max(0, points.findIndex(point => point.fact_id === state.factId)), Boolean(state.factId));
  activation.onpointermove = event => { if (!event.buttons) selectPointer(event); };
  activation.onpointerdown = selectPointer;
  activation.onfocus = () => select(index);
  activation.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    select(Math.max(0, Math.min(points.length - 1, index + (event.key === 'ArrowLeft' ? -1 : 1))));
  };
  activation.onclick = () => openPoint(points[index], activation);
  figure.append(axis, plane, activation);
  return { figure, detail };
}

export function renderView({ host, view, items, hasMore, chartProblem, openFact, openOffer, addSources }) {
  const doc = host.ownerDocument;
  const state = states.get(host) ?? { asTable: false, factId: null };
  states.set(host, state);
  const open = (point, opener) => {
    if (point.proposed || point.state === 'proposed') return openOffer(point.fact_id);
    return openFact(point.fact_id, opener);
  };
  const restoreToggle = state.toggle === doc.activeElement;
  state.toggle = null;
  const section = node(doc, 'div', '', 'wiki-chart');
  host.replaceChildren(section);
  if (chartProblem) {
    const unit = view.expected_unit;
    const message = chartProblem.subject
      ? (unit ? "One value isn't in " + unit : "One value isn't a plain number") + ': ' + chartProblem.subject + '.'
      : 'Every value needs to be a decimal in the same unit.';
    const status = node(doc, 'p', message, 'wiki-chart-problem');
    if (chartProblem.fact_id) status.append(' ', button(doc, 'Open it', event => open(chartProblem, event.currentTarget),
      chartProblem.fact_id));
    section.append(status);
    return;
  }
  if (!items.length) {
    section.append(node(doc, 'p', 'No facts in this section.', 'knowledge-status'));
    return;
  }
  if (hasMore || items.length > plotLimit) {
    section.append(renderTable(doc, items, open, addSources));
    return;
  }
  const points = [...items].sort((a, b) => a.date_ms - b.date_ms || a.fact_id.localeCompare(b.fact_id));
  const invalidDate = points.find(point => !Number.isFinite(new Date(point.date_ms).getTime()));
  if (invalidDate) section.append(node(doc, 'p', 'Can’t plot the date for ' + invalidDate.subject + '.', 'wiki-chart-problem'));
  if (points.length < 3 || invalidDate) {
    section.append(renderTable(doc, items, open, addSources));
    return;
  }
  const firstYear = yearOf(points[0].date_ms), lastYear = yearOf(points.at(-1).date_ms);
  const years = firstYear === lastYear ? firstYear : firstYear + '–' + lastYear;
  const breaks = stretchBreaks(points);
  section.append(node(doc, 'h4', titleOf(points), 'wiki-chart-title'),
    node(doc, 'p', view.filter.field + ', ' + years + unrecordedWords(points, breaks), 'wiki-chart-subtitle'));
  const body = node(doc, 'div');
  const toggle = state.toggle = button(doc, '', () => {
    state.asTable = !state.asTable;
    paint();
  });
  toggle.classList.add('wiki-chart-toggle');
  function paint() {
    toggle.textContent = state.asTable ? 'See as a chart' : 'See as a table';
    if (state.asTable) {
      body.replaceChildren(renderTable(doc, items, open, addSources));
      return;
    }
    const { figure, detail } = renderPlot(doc, points, breaks, view.expected_unit, state, open);
    body.replaceChildren(figure, detail);
    if (points.some(point => point.proposed)) {
      const legend = node(doc, 'p', '', 'wiki-chart-legend');
      for (const [label, proposed] of [['Stated in a source', false], ['Worked out from other facts', true]]) {
        const key = node(doc, 'span', label);
        key.toggleAttribute('data-proposed', proposed);
        legend.append(key);
      }
      body.append(legend);
    }
  }
  section.append(body, toggle);
  paint();
  if (restoreToggle) toggle.focus({ preventScroll: true });
}

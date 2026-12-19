// Each bucket is an elapsed hour, including across a daylight-saving change.
// Centre samples in their intervals and extend the ends to cover the full day.
const HOUR = 3_600_000;
export function activityPlot(activity, asks, deployments, looked) {
  const { start_ms: start, end_ms: end, buckets, dossier_births_ms: births, capped } = activity;
  if (!Number.isSafeInteger(start) || end - start !== 24 * HOUR ||
      buckets.length !== 24 || !buckets.every(n => Number.isSafeInteger(n) && n >= 0))
    throw Error('The activity for this topic could not be confirmed.');
  const high = Math.max(1, ...buckets);
  const points = buckets.map((n, i) => [10 + 20 * i, 80 - n / high * 66]);
  const x = ms => (ms - start) / (end - start) * 480;
  const within = ms => Number.isSafeInteger(ms) && start <= ms && ms <= end;
  const y = at => {
    const i = Math.floor((at - 10) / 20);
    if (i < 0) return points[0][1];
    if (i >= 23) return points[23][1];
    const t = (at - points[i][0]) / 20;
    return points[i][1] + (points[i+1][1] - points[i][1]) * t * t * (3 - 2 * t);
  };
  let line = 'M0 ' + y(0) + ' H10';
  for (const [i, [at, value]] of points.entries()) {
    if (i) line += ` C${at-40/3} ${points[i-1][1]} ${at-20/3} ${value} ${at} ${value}`;
  }
  const count = n => n.toLocaleString() + (capped ? '+' : '');
  return {
    line: line + ' H480', last: y(480), messages: count(buckets.reduce((sum, n) => sum + n, 0)),
    births: count(births.length), ticks: births.filter(within).map(x),
    releases: (deployments ?? []).filter(within).map(x), releasesKnown: deployments !== null,
    questions: asks.map(ask => ask.since_ms).filter(within).map(x).map(at => [at, y(at)]),
    shade: looked > 0 && looked < end ? Math.max(0, x(looked)) : 480,
    hours: [0, 6, 12, 18].map(hour => start + hour * HOUR),
  };
}

let nextChart = 0;
export function activityChart(doc, plot, working, compact = false) {
  const node = (tag, className, text = '') => {
    const el = doc.createElement(tag);
    el.className = className;
    el.textContent = text;
    return el;
  };
  const svg = (tag, attrs) => {
    const el = doc.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  };
  const chart = node('div', 'wh-chart'), graph = node('div', 'wh-graph');
  const image = svg('svg', { viewBox: '-5 -2 490 92', preserveAspectRatio: 'none', role: 'img',
    'aria-label': compact ? `Messages per hour over 24 hours, ${plot.questions.length} open asks for you` :
      `Messages per hour over 24 hours, ${plot.questions.length} open asks for you, ${plot.releasesKnown ? plot.releases.length + ' releases' : 'releases unavailable'}, ${plot.births} new dossiers` });
  const id = 'wheelhouse-fill-' + ++nextChart;
  const fill = svg('linearGradient', { id, x2: '0%', y2: '100%' });
  for (const [offset, opacity] of [[0, .26], [1, .02]])
    fill.append(svg('stop', { offset, 'stop-color': 'var(--accent)', 'stop-opacity': opacity }));
  image.append(fill);
  if (!compact && plot.shade < 479) {
    image.append(svg('rect', { x: plot.shade, y: 0, width: 480 - plot.shade, height: 80, fill: 'var(--accent)', opacity: .07 }));
    const label = svg('text', { x: Math.min(386, plot.shade + 4), y: 75, fill: 'var(--muted)', 'font-size': 10 });
    label.textContent = 'since you looked';
    image.append(label);
  }
  image.append(svg('path', { d: plot.line + ' V80 H0 Z', fill: `url(#${id})` }),
    svg('path', { d: 'M0 80 H480', stroke: 'var(--line)' }));
  for (const at of plot.releases)
    image.append(svg('path', { d: `M${at} 8 V80`, stroke: 'var(--muted)', opacity: .45, 'stroke-dasharray': '1 3' }),
      svg('path', { d: `M${at} 2 l5 5 -5 5 -5 -5 Z`, fill: 'var(--ink)' }));
  if (!compact) for (const at of plot.ticks)
    image.append(svg('path', { d: `M${at} 80 v6`, stroke: 'var(--muted)', 'stroke-width': 1.5 }));
  image.append(svg('path', { d: plot.line, stroke: 'var(--accent)', 'stroke-width': 2.5, fill: 'none' }),
    svg('circle', { cx: 480, cy: plot.last, r: 3, fill: 'var(--accent)' }));
  for (const [cx, cy] of plot.questions)
    image.append(svg('circle', { cx, cy, r: 5, fill: 'var(--highlight)', stroke: 'var(--paper)', 'stroke-width': 2 }));
  if (compact) return image;
  const axis = node('div', 'wh-axis');
  for (const hour of plot.hours) axis.append(node('span', '', new Date(hour).toLocaleTimeString([], { hour: 'numeric' })));
  axis.append(node('span', '', 'now'));
  const legend = node('div', 'wh-legend');
  for (const [kind, text] of [['line', 'messages an hour'], ['ask', 'asked you'], ['release', 'release live'], ['birth', 'new dossier']])
    legend.append(node('span', 'wh-key-' + kind, text));
  graph.append(image, axis, legend);
  const counts = node('div', 'wh-counts');
  for (const [count, label] of [[plot.messages, 'messages, 24\u00a0h'], [plot.births, 'new dossiers'], [working, 'at work now']]) {
    const box = node('div', 'wh-box');
    box.append(node('b', '', count), node('span', '', label));
    counts.append(box);
  }
  chart.append(graph, counts);
  return chart;
}

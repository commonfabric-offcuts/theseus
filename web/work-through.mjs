import { creditedActor } from './message-attribution.mjs';
import { AGENT_PALETTE, defaultColor } from './author-colors.mjs';
import { readFailure } from './freshness.mjs';
import { arcPoint, MESSAGE_PULSE_MS, SHELF_LIMIT, workDay, WorkRun } from './work-through-run.mjs';
import { SPARK_MS, StationTools, TOOL_KINDS } from './work-through-tools.mjs';

const STATIONS = {
  asks: 'Asks', design: 'Design', triage: 'Triage', filing: 'Filing',
  build: 'Build', preview: 'Preview', audit: 'Audit',
};
const TRAY_NAMES = { later: 'Later', next: 'Next', wait: 'Wait', live: 'Live' };
const TRAYS = Object.keys(TRAY_NAMES);
const COUNTERS = [
  ['message', 'Messages'], ['dossier', 'Dossiers'], ['page', 'Pages'],
  ['items', 'Items'], ['release', 'Releases'], ['live', 'Items live'], ['holds', 'Holds in flight'],
];
const TRACKS = [
  ['asks', 'design'], ['asks', 'triage'], ['design', 'dossiers'], ['triage', 'notebook'],
  ['design', 'filing'], ['triage', 'filing'], ['filing', 'later'], ['later', 'next'],
  ['next', 'build'], ['build', 'preview'], ['preview', 'audit'], ['build', 'audit'],
  ['audit', 'wait'], ['wait', 'live'],
];
const PALETTE = {
  light: ['#3a805c', '#3c75ad', '#6464a7', '#835a9f', '#ac5678', '#aa622e', '#307d84', '#68783b'],
  dark: ['#70b690', '#81b4e4', '#a6a2e0', '#c19bd7', '#e68eac', '#e1a074', '#78c0c3', '#a8b974'],
};
const PAUSE = 8000;
const WINDOW = 48 * 60 * 60 * 1000;
const CATCH_MS = 600;
const HOLDER_ROW = 32;

function snapshotRevision(page) {
  const { pipeline, pipeline_facts } = page.relevant_versions;
  return `${pipeline}:${pipeline_facts}`;
}

function layout(width, seats) {
  const compact = width < 700;
  const rows = Math.max(3, ...Object.values(seats).map(height => height / 14));
  const room = 1 + (rows - 3) * .16;
  const box = (x, y, w, h) => ({ x: x * width - w / 2, y: y * room, w, h });
  const pill = (key, x, y) => box(x, y, compact ? 128 : 132, Math.max(68, seats[key] + 40));
  const tray = (x, y, h = 82) => box(x, y, compact ? 130 : 148, h);
  const shelf = (x, y) => box(x, y, 116, 70);
  const boxes = compact ? {
    asks: pill('asks', .32, 24), design: pill('design', .27, 128), triage: pill('triage', .27, 245),
    dossiers: shelf(.74, 152), notebook: shelf(.74, 252), filing: pill('filing', .38, 362),
    later: tray(.27, 478), next: tray(.73, 501, 92), build: pill('build', .68, 606),
    preview: pill('preview', .29, 709), audit: pill('audit', .68, 815), wait: tray(.53, 932), live: tray(.53, 1046),
  } : {
    asks: pill('asks', .14, 34), design: pill('design', .14, 145), triage: pill('triage', .14, 253),
    dossiers: shelf(.108, 357), notebook: shelf(.184, 444), filing: pill('filing', .36, 202),
    later: tray(.35, 365), next: tray(.56, 365, 92), build: pill('build', .57, 202),
    preview: pill('preview', .70, 65), audit: pill('audit', .79, 202), wait: tray(.77, 378), live: tray(1, 240),
  };
  let height = Math.ceil((compact ? 1153 : 485) * room);
  if (!compact) {
    const { audit, wait, live } = boxes;
    live.x = width - live.w - 8;
    if (live.x < audit.x + audit.w + 8) live.y = Math.max(live.y, audit.y + audit.h + 44);
    if (live.x < wait.x + wait.w + 24) wait.y = Math.max(wait.y, live.y + live.h + 24);
    height = Math.max(height, Math.ceil(wait.y + wait.h + 25), Math.ceil(boxes.notebook.y + boxes.notebook.h + 15));
  }
  return { boxes, compact, height };
}

function colorFor(palette, color, fallback) {
  return palette[AGENT_PALETTE.indexOf(color)] ?? fallback;
}

function rounded(ctx, { x, y, w, h }, radius, fill, stroke, strokeWidth = 1) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.strokeStyle = stroke;
  ctx.lineWidth = strokeWidth;
  ctx.stroke();
}

function dot(ctx, x, y, radius, color) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fillStyle = color;
  ctx.fill();
}

function label(ctx, value, x, y, maxWidth, color, bold = false, size = bold ? 11 : 10) {
  ctx.font = `${bold ? 'bold ' : ''}${size}px system-ui, sans-serif`;
  ctx.fillStyle = color;
  let shown = value;
  if (ctx.measureText(shown).width > maxWidth) {
    const letters = [...shown];
    while (letters.length && ctx.measureText(letters.join('') + '…').width > maxWidth) letters.pop();
    shown = letters.join('') + '…';
  }
  ctx.fillText(shown, x, y);
}

function track(ctx, source, destination, compact, held, theme) {
  const from = center(source), to = center(destination);
  let bend = compact ? [from.x, to.y] : [(from.x + to.x) / 2, (from.y + to.y) / 2 - 25];
  if (held && compact) {
    // Route along the right edges so the taller arc clears both tallies.
    from.x = source.x + source.w;
    to.x = destination.x + destination.w;
    bend = [Math.max(from.x, to.x) + 26, (from.y + to.y) / 2];
  } else if (held) {
    // The hosted tally ends 22 pixels under the station.
    from.y = source.y + source.h + 30;
    to.y = destination.y + destination.h + 30;
    bend = [(from.x + to.x) / 2, Math.max(from.y, to.y) + 72];
  }
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.quadraticCurveTo(...bend, to.x, to.y);
  ctx.setLineDash(held ? [6, 7] : []);
  ctx.lineCap = 'round';
  ctx.lineWidth = 4;
  ctx.strokeStyle = held ? theme.hold : theme.track;
  ctx.stroke();
  ctx.setLineDash([]);
}

function station(ctx, box, name, seats, stride, extra, ring, theme) {
  const { x, y, w, h } = box;
  const edge = seats[0]?.color ?? theme.edge;
  if (ring >= 0 && ring < 1) {
    const spread = 4 + 13 * ring;
    ctx.globalAlpha = .65 * (1 - ring);
    rounded(ctx, { x: x - spread, y: y - spread, w: w + 2 * spread, h: h + 2 * spread }, 22 + spread, null, edge, 2);
    ctx.globalAlpha = 1;
  }
  rounded(ctx, box, 22, theme.station, edge, 2);
  label(ctx, name, x + 15, y + (seats.length ? 22 : 38), w - 30, theme.ink, true);
  for (const [index, seat] of seats.entries()) {
    const line = y + 40 + index * stride;
    dot(ctx, x + 17, line - 3, 3, seat.color);
    label(ctx, seat.name, x + 26, line, w - 37, theme.muted);
  }
  if (extra) label(ctx, `+${extra}`, x + 26, y + 40 + seats.length * stride, w - 37, theme.muted);
}

function center(box) {
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

function toolBar(ctx, left, y, width, tally, theme) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(left, y, width, 5, 2.5);
  ctx.clip();
  ctx.fillStyle = theme.track;
  ctx.fillRect(left, y, width, 5);
  let x = left;
  for (const [kind, share] of tally.segments) {
    ctx.fillStyle = theme.tools[kind];
    ctx.fillRect(x, y, share * width, 5);
    x += share * width;
  }
  if (tally.unknown) {
    ctx.fillStyle = theme.paper;
    ctx.fillRect(x, y, left + width - x, 5);
    ctx.strokeStyle = theme.edge;
    ctx.setLineDash([3, 2]);
    ctx.lineWidth = 1;
    ctx.strokeRect(x + .5, y + .5, left + width - x - 1, 4);
  }
  ctx.restore();
}

function toolStrip(ctx, box, tally, theme) {
  const left = box.x + 12;
  const width = box.w - 24;
  const y = box.y + box.h + 5;
  toolBar(ctx, left, y, width, tally, theme);
  for (const [i, line] of tally.lines.entries()) label(ctx, line, left, y + 17 + i * 11, width, theme.muted, false, 9);
}

function toolSparks(ctx, sparks, now, boxes, stationFor, theme) {
  for (const { by, kinds, started } of sparks) {
    const box = boxes[stationFor(by)];
    const t = (now - started) / SPARK_MS;
    const x = box.x + box.w / 2;
    const y = box.y + 12;
    let index = 0;
    ctx.globalAlpha = (1 - t) ** 1.4;
    for (const [kind, count] of kinds) {
      for (let n = 0; n < count; n++, index++) {
        const direction = index % 2 ? -1 : 1;
        const spread = 22 + (index * 19) % 73;
        const rise = 18 + (index * 11) % 43;
        dot(ctx, x + direction * spread * t, y - rise * 4 * t * (1 - t) + 31 * t * t, 2, theme.tools[kind]);
      }
    }
    ctx.globalAlpha = 1;
  }
}

function tray(ctx, box, name, count, live, theme, places) {
  const { x, y, w } = box;
  rounded(ctx, box, 10, live ? theme.live : theme.tray, live ? theme.gold : theme.edge, live ? 2 : 1);
  const full = `${name}${places ? ' · ' + places : ''} · ${count}`;
  ctx.font = 'bold 11px system-ui, sans-serif';
  const wrapped = places && ctx.measureText(full).width > w - 22;
  label(ctx, wrapped ? `${name} · ${count}` : full, x + 11, y + 21, w - 22, theme.ink, true);
  if (wrapped) label(ctx, places, x + 11, y + 34, w - 22, theme.muted);
  return wrapped ? 49 : 35;
}

function itemBall(ctx, point, number, theme, { gold = false, held = false, spin = null } = {}) {
  const { x, y } = point;
  dot(ctx, x, y, gold ? 11 : 8.5, gold ? theme.gold : theme.item);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 7.5px system-ui, sans-serif';
  ctx.fillStyle = gold ? theme.goldInk : theme.itemInk;
  ctx.fillText(String(number), x, y, gold ? 18 : 15);
  ctx.textAlign = 'start';
  ctx.textBaseline = 'alphabetic';
  if (held || spin != null) {
    ctx.lineWidth = 2;
    if (held) {
      ctx.beginPath();
      ctx.strokeStyle = theme.red;
      ctx.arc(x, y, 10.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (spin != null) {
      ctx.beginPath();
      ctx.strokeStyle = theme.green;
      ctx.arc(x, y, held ? 13.5 : 11, spin, spin + 2.1);
      ctx.stroke();
    }
  }
}

function trayPoint(box, top, across, index) {
  return { x: box.x + 13 + index % across * 17.5, y: box.y + top + Math.floor(index / across) * 18 };
}

function runBalls(ctx, run, places, boxes, tops, across, counts, theme, hit, reduced) {
  const draw = (point, number, options) => {
    itemBall(ctx, point, number, theme, options);
    hit(options?.gold ? 'release' : 'item', number, point, options?.gold ? 11 : 8.5);
  };
  const leg = run.active?.writing ? null : run.active;
  const moving = new Set(leg?.items);
  const point = (at, index) => {
    const box = boxes[at];
    if (at === 'live') return { x: box.x + 18, y: box.y + 39 };
    if (Object.hasOwn(tops, at)) return trayPoint(box, tops[at], across, Math.min(index, across * 3 - 1));
    return { x: box.x + box.w - 15 - Math.min(index, 2) * 20, y: box.y + 15 };
  };
  const release = run.release;
  if (release != null) draw(point('live', 0), release, { gold: true });
  for (const at of ['later', 'next', 'wait', 'build', 'preview', 'audit']) {
    const parked = places.get(at) ?? [];
    const slots = Object.hasOwn(tops, at) ? across * 3 : 3;
    for (const [index, { number, held }] of parked.slice(0, slots).entries()) {
      if (!moving.has(number)) {
        draw(point(at, index), number, { held, spin: !reduced && at === 'build' ? run.phase / 230 : null });
      }
    }
    if (run.mode === 'live' && Object.hasOwn(tops, at)) {
      const incoming = leg?.to === at && leg.from !== at ? leg.items.length : 0;
      for (let i = parked.length; i < Math.min(slots, (counts[at] ?? 0) - incoming); i++) {
        const atSlot = point(at, i);
        dot(ctx, atSlot.x, atSlot.y, 3.5, theme.ball);
      }
    }
  }
  if (!leg) return;
  const progress = leg.elapsed / leg.duration;
  if (leg.release != null && !leg.gather) {
    const at = arcPoint(center(boxes.wait), point('live', 0), progress);
    draw(at, leg.release, { gold: true });
    return;
  }
  if (leg.gather) draw(center(boxes.wait), leg.release, { gold: true });
  const arrivals = (places.get(leg.to) ?? []).filter(item => !moving.has(item.number)).length;
  for (const [index, number] of leg.items.slice(0, across * 3).entries()) {
    const prior = run.positions.get(number);
    const from = prior?.at ?? leg.from;
    const slot = (places.get(from) ?? []).findIndex(item => item.number === number);
    const first = point(from, slot < 0 ? index : slot);
    const last = leg.gather ? center(boxes.wait) : point(leg.to, arrivals + index);
    draw(arcPoint(first, last, progress), number, { held: leg.held || prior?.held });
  }
}

function shelfPoint(box, index) {
  return { x: box.x + 12 + index % 8 * 13, y: box.y + 34 + Math.floor(index / 8) * 13 };
}

function writingBall(ctx, kind, { x, y }, theme) {
  if (kind === 'dossier') {
    dot(ctx, x, y, 6, theme.dossier);
  } else {
    dot(ctx, x, y, 5.5, theme.page);
    ctx.strokeStyle = theme.pageEdge;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

function writingBalls(ctx, run, boxes, theme, hit) {
  const draw = (kind, id, point) => {
    writingBall(ctx, kind, point, theme);
    hit(kind, id, point, kind === 'dossier' ? 6 : 5.5);
  };
  const leg = run.active;
  for (const [shelf, kind] of [['dossiers', 'dossier'], ['notebook', 'page']]) {
    const capacity = leg?.writing && leg.to === shelf ? SHELF_LIMIT - 1 : SHELF_LIMIT;
    const parked = run.shelves[shelf];
    const occupied = Math.min(parked.length, capacity);
    for (let index = 0; index < occupied; index++) {
      draw(kind, parked[parked.length - occupied + index], shelfPoint(boxes[shelf], index));
    }
  }
  if (!leg?.writing) return;
  const { writing } = leg;
  const progress = (leg.elapsed / leg.duration) ** 2;
  if (writing.kind === 'message') {
    for (const target of leg.destinations) {
      const { x, y } = center(boxes[target]);
      const point = { x, y: 4 + (y - 4) * progress };
      dot(ctx, point.x, point.y, 3.6, theme.message);
      hit('message', writing.id, point, 3.6);
    }
    return;
  }
  const to = shelfPoint(boxes[leg.to], Math.min(run.shelves[leg.to].length, SHELF_LIMIT - 1));
  const from = leg.from ? center(boxes[leg.from]) : { x: to.x, y: 6 };
  draw(writing.kind, writing.id, { x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress });
}

// Public replies carry their author and the exact Ask they answer. A review
// gate is a question that holds the piece. A preview review answers an Ask
// with an image attached in the same Build topic.
function reviewSeats(items, pieceId) {
  const publicItems = items.filter(item => !item.whisper && !item.withheld && !item.removal);
  const asks = new Map(publicItems.filter(item => item.intent === 'ask').map(item => [item.id, item]));
  const seats = [];
  for (const item of publicItems) {
    const ask = asks.get(item.reply_to);
    if (!ask?.addressees.includes(item.author_id)) continue;
    if (ask.blocks?.kind === 'piece' && ask.blocks.ref === pieceId) {
      seats.push(['audit', item.writer_id ?? item.author_id, item.sent_ms, item.seq]);
    } else if (!ask.blocks && ask.attachments.some(file => file.content_type?.startsWith('image/'))) {
      seats.push(['preview', item.writer_id ?? item.author_id, item.sent_ms, item.seq]);
    }
  }
  return seats;
}

export class WorkThroughPage {
  constructor({ host, view }) {
    this.host = host;
    this.view = view;
    this.doc = host.ownerDocument;
    this.win = this.doc.defaultView;
    this.canvas = this.doc.createElement('canvas');
    this.canvas.setAttribute('role', 'img');
    this.message = this.doc.createElement('p');
    this.message.className = 'work-through-status muted';
    this.message.setAttribute('role', 'status');
    this.run = new WorkRun(actor => this.stationFor(actor));
    this.tools = new StationTools();
    const controls = this.doc.createElement('div');
    controls.className = 'work-through-controls';
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', 'Playback');
    this.buttons = new Map();
    for (const [mode, title] of [['live', 'Live'], ['replay', 'Replay ×4'], ['pause', 'Pause']]) {
      const button = this.doc.createElement('button');
      button.type = 'button';
      button.textContent = title;
      button.addEventListener('click', () => {
        this.run.choose(mode);
        if (this.run.paused || this.run.mode === 'replay') this.tools.stopSparks();
        if (this.run.paused) this.rings.clear();
        this.paint();
      });
      this.buttons.set(mode, button);
      controls.append(button);
    }
    this.detail = this.doc.createElement('p');
    this.detail.className = 'work-through-detail';
    this.detail.setAttribute('role', 'status');
    const counters = this.doc.createElement('ul');
    counters.className = 'work-through-counters';
    counters.setAttribute('role', 'list');
    counters.setAttribute('aria-label', 'Run counters');
    this.counterValues = new Map();
    for (const [key, title] of COUNTERS) {
      const row = this.doc.createElement('li');
      row.dataset.counter = key;
      const value = this.doc.createElement('strong');
      row.append(title, ' ', value);
      counters.append(row);
      this.counterValues.set(key, value);
    }
    const holdings = this.doc.createElement('details');
    holdings.className = 'work-through-holdings';
    holdings.open = true;
    const summary = this.doc.createElement('summary');
    summary.textContent = 'Stations and trays';
    this.holdings = this.doc.createElement('ul');
    this.holdings.setAttribute('role', 'list');
    holdings.append(summary, this.holdings);
    const toolKey = this.doc.createElement('ul');
    toolKey.className = 'work-through-tool-key';
    toolKey.setAttribute('role', 'list');
    toolKey.setAttribute('aria-label', 'Tool key');
    for (const [kind, title] of TOOL_KINDS) {
      const entry = this.doc.createElement('li');
      entry.style.setProperty('--dot', `var(--work-tool-${kind})`);
      entry.textContent = title;
      toolKey.append(entry);
    }

    this.hits = [];
    this.pointerPoint = null;
    this.itemTitles = new Map();
    this.itemNotes = new Map();
    this.canvas.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      const { clientX, clientY } = event;
      const previous = this.pointerPoint;
      // WebKit can send a mouse move at the touch point after a tap scrolls.
      if (previous?.tap && previous.clientX === clientX && previous.clientY === clientY) return;
      this.pointerPoint = { clientX, clientY };
      this.pointAt(this.pointerPoint);
    });
    this.canvas.addEventListener('pointerleave', event => {
      if (event.pointerType === 'touch' || this.pointerPoint?.tap) return;
      this.pointerPoint = null;
      this.selectBall(null);
    });
    this.canvas.addEventListener('pointerdown', event => {
      this.touchTap = event.pointerType === 'touch';
    });
    this.canvas.addEventListener('click', event => {
      if (this.touchTap) {
        this.pointerPoint = { clientX: event.clientX, clientY: event.clientY, tap: true };
      }
      this.pointAt(event, 14);
      if (this.touchTap && this.selected) this.detail.scrollIntoView({ block: 'nearest' });
      this.touchTap = false;
    });

    host.append(controls, this.canvas, this.detail, this.message, counters, toolKey, holdings);
    this.counts = {};
    this.members = new Map();
    this.seats = new Map();
    this.pieceSeats = new Map();
    this.openLanes = null;
    this.rings = new Map();
    this.topics = new Map();
    this.dark = this.win.matchMedia('(prefers-color-scheme: dark)');
    this.motion = this.win.matchMedia('(prefers-reduced-motion: reduce)');
    this.resize = new this.win.ResizeObserver(() => this.paint());
    this.resize.observe(host);
    this.repaint = () => this.paint();
    this.visibility = () => {
      if (this.doc.hidden) this.pause();
      else void this.refresh();
    };
    this.doc.addEventListener('visibilitychange', this.visibility);
    this.dark.addEventListener('change', this.repaint);
    this.motion.addEventListener('change', this.repaint);
    this.paint();
  }

  pause() {
    this.pointerPoint = null;
    this.selectBall(null);
    clearTimeout(this.timer);
    this.reading?.abort();
    this.reading = null;
    this.win.cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.rings.clear();
    this.tools.stopSparks();
    this.run.messagePulses.clear();
    this.run.suspend();
    this.visibleSince = this.caughtAfter = null;
  }

  dispose() {
    this.pause();
    this.resize.disconnect();
    this.doc.removeEventListener('visibilitychange', this.visibility);
    this.dark.removeEventListener('change', this.repaint);
    this.motion.removeEventListener('change', this.repaint);
  }

  clearScope() {
    this.discovered = false;
    this.scope = this.cursor = this.lastSnapshot = this.visibleSince = this.caughtAfter = null;
    this.members.clear();
    this.choices = null;
    this.counts = {};
    this.pointerPoint = null;
    this.selectBall(null);
    this.itemTitles.clear();
    this.itemNotes.clear();
    this.pieces = [];
    this.queues = null;
    this.snapshotRevision = null;
    this.latestRelease = null;
    this.run.resetDay();
    this.tools.resetDay();
    this.tools.turns.clear();
    this.tools.stations = {};
    this.seats.clear();
    this.pieceSeats.clear();
    this.openLanes = null;
    this.topics.clear();
    this.rings.clear();
    this.paint();
  }

  record(station, actor, ms, caught = this.caughtAfter != null && ms >= this.caughtAfter) {
    const seats = this.seats.get(station) ?? new Map();
    if (actor && (!seats.has(actor) || seats.get(actor) < ms)) {
      seats.set(actor, ms);
      this.seats.set(station, seats);
    }
    if (caught && !this.motion.matches && !this.run.paused) {
      this.rings.set(station, this.win.performance.now());
    }
  }

  recordPieceSeat(pieceId, station, actor, ms) {
    const seats = this.pieceSeats.get(pieceId) ?? new Map();
    const previous = seats.get(station);
    if (!previous || ms >= previous.ms) {
      seats.set(station, { actor, ms });
      this.pieceSeats.set(pieceId, seats);
    }
  }

  async refresh() {
    if (this.doc.hidden || this.reading) return;
    clearTimeout(this.timer);
    const read = new AbortController();
    this.reading = read;
    const get = (name, args = {}) => this.view(name, args, read.signal);
    const now = Date.now();
    this.visibleSince ??= now;
    let delay = PAUSE;
    try {
      if (!this.discovered) {
        const health = await get('health');
        if (read.signal.aborted) return;
        this.discovered = true;
        this.scope = health.work_pipeline_id;
        this.counts.live = this.scope ? health.release?.items?.length ?? 0 : 0;
        this.liveAt = health.release?.deployed_ms ?? 0;
        this.latestRelease = health.release?.release ?? null;
      }
      if (!this.scope) {
        this.message.textContent = 'No release pipeline is available here.';
        this.paint();
        return;
      }
      const scoped = (name, args) => get(name, { ...args, workspace_id: this.scope });
      const today = workDay(now);
      const expired = this.cursor && this.cursor.window.from_ms !== today;
      if (expired) {
        this.cursor = null;
        this.lastSnapshot = this.snapshotRevision = this.caughtAfter = null;
        this.run.resetDay();
        this.tools.resetDay();
        this.pieceSeats.clear();
        for (const piece of this.topics.values()) delete piece.readAt;
      }
      const [events, roleRoster] = await Promise.all([
        scoped('pipeline_events', {
          limit: 100, include_tool_usage: true, include_lanes: true, ...(this.cursor ? { cursor: this.cursor } : {
            window: { from_ms: today, until_ms: today + WINDOW }, include_writing: true, include_commands: true,
          }),
        }),
        scoped('role_stations', {}),
      ]);
      if (read.signal.aborted) return;
      if (roleRoster.workspace_id !== this.scope) throw Error('The role assignments could not be confirmed.');
      const stations = Object.fromEntries(Object.entries(roleRoster.stations).map(
        ([station, indices]) => [station, indices.map(index => roleRoster.holders[index])]));
      // The diagram has distinct work steps for these combined assignments.
      if (stations.intake) {
        stations.design = stations.preview;
        stations.triage = stations.filing = stations.intake;
      }
      const lanes = events.open_lanes;
      if (lanes) {
        const currentLanes = new Map(lanes.items.map(row => [row.piece_id, row]));
        let after = lanes.after, complete = true;
        while (after) {
          const part = await scoped('pipeline_events', { cursor: events.cursor, limit: 1, include_lanes: true, lane_after: after });
          if (read.signal.aborted) return;
          if (part.open_lanes?.commit_seq !== lanes.commit_seq || part.open_lanes.after === after) {
            complete = false;
            break;
          }
          for (const row of part.open_lanes.items) currentLanes.set(row.piece_id, row);
          after = part.open_lanes.after;
        }
        if (complete) this.openLanes = currentLanes;
        else delay = 250;
      }
      const eventRevision = snapshotRevision(events);
      if (this.snapshotRevision !== eventRevision || now - this.lastSnapshot >= 30000) {
        const [pipeline, later, next] = await Promise.all([
          scoped('pipeline', { section: 'now', limit: 1 }),
          scoped('pipeline', { section: 'later', limit: 24 }),
          scoped('pipeline', { section: 'next', limit: 24 }),
        ]);
        if (read.signal.aborted) return;
        if (!pipeline.pipeline?.enabled || !pipeline.pipeline.ships_in_releases) {
          this.clearScope();
          return;
        }
        // A tray read can see a commit the event cursor has yet to return.
        if ([pipeline, later, next].every(page => snapshotRevision(page) === eventRevision)) {
          this.snapshotRevision = eventRevision;
          this.owner = pipeline.pipeline.owner;
          this.counts.later = pipeline.counts.later ?? 0;
          this.counts.next = pipeline.counts.next ?? 0;
          this.counts.wait = pipeline.facts.approved_waiting.length;
          this.lastSnapshot = now;
          this.pieces = pipeline.pieces;
          this.itemTitles.clear();
          this.itemNotes.clear();
          for (const item of [...pipeline.items, ...later.items, ...next.items]) this.itemTitles.set(item.number, item.title);
          this.queues = { later: later.items.map(item => item.number), next: next.items.map(item => item.number) };
          for (const piece of pipeline.pieces) {
            const holds = piece.stages_so_far?.filter(entry =>
              entry.stage_id === 'review' && ['held', 'sent back'].includes(entry.left_outcome)).length ?? 0;
            for (const number of piece.items) {
              if (piece.titles?.[number]) this.itemTitles.set(number, piece.titles[number]);
              this.itemNotes.set(number, holds);
            }
            if (piece.topic?.id && !this.topics.has(piece.topic.id)) {
              this.topics.set(piece.topic.id, { id: piece.id, ms: piece.started?.ms ?? now });
            }
            if (piece.started && !this.openLanes?.get(piece.id)?.actor_id) {
              this.record('build', creditedActor(piece.started), piece.started.ms);
              this.recordPieceSeat(piece.id, 'build', creditedActor(piece.started), piece.started.ms);
            }
          }
        } else {
          delay = 250;
        }
      }
      if (!this.choices) {
        const choices = new Map();
        let cursor;
        do {
          const page = await get('colors', { limit: 100, ...(cursor ? { cursor } : {}) });
          if (read.signal.aborted) return;
          for (const item of page.items) choices.set(item.actor_id, item.color);
          cursor = page.next_cursor;
        } while (cursor);
        this.choices = choices;
      }
      if (!this.members.size || Object.values(stations).flat().some(
        holder => !this.members.has(holder.actor_id))) {
        const directory = new Map();
        let cursor;
        do {
          const members = await scoped('workspace_members', { limit: 100, ...(cursor ? { cursor } : {}) });
          if (read.signal.aborted) return;
          for (const member of members.items) directory.set(member.actor_id, member);
          cursor = members.next_cursor;
        } while (cursor);
        this.members = directory;
      }
      this.tools.stations = stations;
      for (const event of events.items) {
        if (event.kind === 'filed') this.record('filing', creditedActor(event), event.ms);
        if (event.kind === 'build') {
          const builder = event.lane_actor_id ?? creditedActor(event);
          this.record('build', builder, event.ms);
          if (event.round === 1) this.recordPieceSeat(event.piece_id, 'build', builder, event.ms);
        }
        if (event.kind === 'release' && event.deployed_ms >= this.liveAt) {
          this.liveAt = event.deployed_ms;
          this.latestRelease = event.release;
          this.counts.live = event.items.length;
        }
        if (event.topic_id && event.piece_id) {
          const previous = this.topics.get(event.topic_id);
          if (!previous || event.ms > previous.ms) {
            const through = previous?.id === event.piece_id ? previous.through : null;
            this.topics.set(event.topic_id, { id: event.piece_id, ms: event.ms, through });
          }
        }
      }
      if (this.snapshotRevision === eventRevision) {
        this.run.setSnapshot(this.pieces, this.latestRelease, this.queues, eventRevision, this.openLanes);
      }
      // Untimed pages animate only after a poll in the current visible interval.
      const commands = events.items.filter(event => event.kind === 'command');
      const work = events.items.filter(event => event.kind !== 'command');
      const catchUp = this.caughtAfter == null;
      this.tools.receive(commands, events.tool_turns ?? [],
        !catchUp && this.run.mode === 'live' && !this.run.paused && !this.motion.matches);
      this.run.receive(work, events.has_more, this.visibleSince, eventRevision, !catchUp);
      this.cursor = events.cursor;
      const recent = [...this.topics].sort((a, b) => b[1].ms - a[1].ms).slice(0, 4);
      this.topics = new Map(recent);
      for (const [topicId, piece] of recent) {
        // Only the newest page of recent piece topics contributes seats here.
        if (piece.readAt && now - piece.readAt < 30000) continue;
        try {
          const { items } = await get('topic_messages', { topic_id: topicId, direction: 'before', limit: 30 });
          if (read.signal.aborted) return;
          // Review topics are read on their own schedule. Use their last
          // sequence and the current visible interval to catch each new reply.
          for (const [station, actor, ms, seq] of reviewSeats(items, piece.id)) {
            const caught = piece.through != null && seq > piece.through && ms >= this.visibleSince;
            this.record(station, actor, ms, caught);
            this.recordPieceSeat(piece.id, station, actor, ms);
          }
          piece.through = Math.max(piece.through ?? 0, ...items.map(item => item.seq));
        } catch (error) {
          if (read.signal.aborted) return;
          if (!['FORBIDDEN', 'NOT_FOUND'].includes(readFailure(error).code)) throw error;
        }
        piece.readAt = now;
      }
      this.message.textContent = '';
      if (events.has_more) delay = 250;
      else this.caughtAfter = now;
      this.paint();
    } catch (error) {
      if (read.signal.aborted) return;
      if (readFailure(error).kind === 'forbidden') this.clearScope();
      this.message.textContent = 'The work canvas could not read the latest work. It will try again.';
    } finally {
      if (this.reading === read) {
        this.reading = null;
        if (this.scope || !this.discovered) this.timer = setTimeout(() => { void this.refresh(); }, delay);
      }
    }
  }

  pointAt(event, minimumRadius = 8) {
    const bounds = this.canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    let best = null;
    let closest = Infinity;
    for (const hit of this.hits) {
      const distance = Math.hypot(hit.x - x, hit.y - y);
      if (distance <= Math.max(hit.radius + 2, minimumRadius) && distance <= closest) {
        best = hit;
        closest = distance;
      }
    }
    const toolStation = this.toolHits?.find(box =>
      x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h);
    this.selectBall(best ?? (toolStation && { kind: 'tools', id: toolStation.station, actor: toolStation.actor }));
  }

  selectBall(ball) {
    if (this.selected?.kind === ball?.kind && this.selected?.id === ball?.id && this.selected?.actor === ball?.actor) return;
    clearTimeout(this.detailTimer);
    this.detailRead?.abort();
    this.selected = ball;
    this.selectionTitle = null;
    this.showDetail();
    if (ball?.kind !== 'item' || this.itemTitles.has(ball.id) || !this.scope) return;
    const read = new AbortController();
    this.detailRead = read;
    this.detailTimer = setTimeout(async () => {
      try {
        const { item } = await this.view('pipeline_item', { workspace_id: this.scope, number: ball.id }, read.signal);
        if (!read.signal.aborted) {
          this.selectionTitle = item.title;
          this.showDetail();
        }
      } catch {
        // Keep the ball's recorded number if its current title is unavailable.
      } finally {
        if (this.detailRead === read) this.detailRead = null;
      }
    }, 120);
  }

  showDetail() {
    const ball = this.selected;
    const fields = [];
    const name = actor => this.members.get(actor)?.name ?? actor;
    if (ball?.kind === 'item') {
      fields.push(`item ${ball.id}`, this.itemTitles.get(ball.id) ?? this.selectionTitle);
      const place = this.run.positions.get(ball.id);
      const tray = TRAY_NAMES[place?.at];
      const seat = this.pieceSeats.get(place?.pieceId)?.get(place?.at);
      if (tray) fields.push(`in ${tray}`);
      else if (place?.at === 'build' && place.laneActor) fields.push(`with ${name(place.laneActor)}`);
      else if (seat) fields.push(`with ${name(seat.actor)}`);
      const holds = Math.max(this.run.holdCounts.get(ball.id) ?? 0,
        this.run.mode === 'live' ? this.itemNotes.get(ball.id) ?? 0 : 0);
      if (holds) fields.push(`held ${holds}×`);
    } else if (ball?.kind === 'release') {
      fields.push(ball.id === this.run.release ? `Live in release ${ball.id}` : `Release ${ball.id}`);
    } else if (ball?.kind === 'tools') {
      const tally = this.stationTally(ball.id, ball.actor);
      fields.push(STATIONS[ball.id], tally && ball.actor ? name(ball.actor) : null, tally?.detail);
    } else if (ball) {
      const record = this.run.records.get(ball.id);
      if (record?.kind === 'message') {
        fields.push('Message', `from ${name(creditedActor(record))}`, `to ${record.addressees.map(name).join(', ')}`);
      } else if (record?.kind === 'dossier') {
        fields.push('Dossier', `opened by ${name(creditedActor(record))}`);
      } else if (record?.kind === 'page') {
        fields.push('Notebook page', `by ${name(creditedActor(record))}`);
      }
    }
    const text = fields.filter(Boolean).join(' · ');
    if (ball?.kind === 'tools' && this.canvas.title !== text) this.canvas.title = text;
    else if (ball?.kind !== 'tools' && this.canvas.hasAttribute('title')) this.canvas.removeAttribute('title');
    if (this.detail.textContent !== text) this.detail.textContent = text;
  }

  showReading(places, trayCounts) {
    const inFlight = new Set();
    for (const station of ['build', 'preview', 'audit']) {
      for (const { number, held } of places.get(station) ?? []) {
        if (held) inFlight.add(number);
      }
    }
    if (this.run.active?.held) for (const number of this.run.active.items) inFlight.add(number);
    const totals = { ...this.run.totals, items: this.run.itemNumbers.size, live: trayCounts.live, holds: inFlight.size };
    for (const [key, value] of this.counterValues) {
      if (value.textContent !== String(totals[key])) value.textContent = String(totals[key]);
    }
    const briefItems = at => (places.get(at) ?? []).slice(0, 3)
      .map(({ number }) => `item ${number}${this.itemTitles.has(number) ? ' ' + this.itemTitles.get(number) : ''}`);
    const lines = Object.entries(STATIONS).map(([key, title]) => {
      const current = this.run.mode === 'live' && Object.hasOwn(this.tools.stations, key);
      const actors = this.stationPeople(key);
      const name = actor => this.members.get(actor)?.name ?? actor;
      const seated = (current ? actors : actors.slice(0, 3)).map(name).join(', ');
      const empty = current && actors.length === 0 ? 'No assigned agent' : null;
      const detail = [seated, empty, ...briefItems(key), this.stationTally(key)?.detail].filter(Boolean).join(' · ') || 'Empty';
      const tallies = current && actors.length > 1 ? actors.slice(0, 2).flatMap(actor => {
        const tally = this.stationTally(key, actor);
        return tally ? [`${name(actor)} · ${tally.detail}`] : [];
      }) : [];
      return [title, detail, tallies];
    });
    const quantity = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'}`;
    lines.push(['Dossiers', quantity(this.run.shelves.dossiers.length, 'dossier')],
      ['Notebook', quantity(this.run.shelves.notebook.length, 'page')]);
    for (const key of TRAYS) {
      const detail = briefItems(key);
      if (key === 'live' && this.run.release != null) detail.unshift(`Release ${this.run.release}`);
      lines.push([TRAY_NAMES[key], [quantity(trayCounts[key], 'item'), ...detail].join(' · ')]);
    }
    const key = JSON.stringify(lines);
    if (this.holdingsKey !== key) {
      this.holdingsKey = key;
      this.holdings.replaceChildren(...lines.map(([title, value, tallies]) => {
        const row = this.doc.createElement('li');
        const name = this.doc.createElement('strong');
        name.textContent = title;
        row.append(name, ` · ${value}`);
        for (const tally of tallies ?? []) {
          const detail = this.doc.createElement('small');
          detail.className = 'work-through-holder-tally';
          detail.textContent = tally;
          row.append(detail);
        }
        return row;
      }));
    }
  }

  seat(actor, theme) {
    const member = this.members.get(actor);
    const color = this.choices?.get(actor) ?? defaultColor(actor, member?.kind ?? 'agent');
    return { name: member?.name ?? actor, color: colorFor(theme.palette, color, theme.human) };
  }

  visibleBuildSeats() {
    if (this.openLanes == null) return this.seats.get('build') ?? new Map();
    const seats = new Map();
    if (this.run.mode === 'live') {
      for (const { piece_id, stage_id, actor_id } of this.openLanes.values()) {
        if (stage_id !== 'build') continue;
        const fallback = this.pieceSeats.get(piece_id)?.get('build');
        const actor = actor_id ?? fallback?.actor;
        if (actor) seats.set(actor, fallback?.ms ?? 0);
      }
    } else {
      for (const place of this.run.positions.values()) {
        if (place.at === 'build' && place.laneActor) seats.set(place.laneActor, 0);
      }
    }
    return seats;
  }

  stationFor(actor) {
    const liveBuildLanes = this.run.mode === 'live' && this.openLanes != null;
    if (liveBuildLanes && this.visibleBuildSeats().has(actor)) return 'build';
    let at = 'asks';
    let latest = -Infinity;
    for (const [station, seats] of this.seats) {
      const seenAt = (station === 'build' ? this.visibleBuildSeats() : seats).get(actor);
      if (seenAt > latest) {
        latest = seenAt;
        at = station;
      }
    }
    const stations = Object.keys(this.tools.stations).filter(station => Object.hasOwn(STATIONS, station));
    if (this.run.mode !== 'live' || !stations.length) return at;
    const assigned = stations.filter(station => (!liveBuildLanes || station !== 'build')
      && this.tools.stations[station].some(holder => holder.actor_id === actor));
    return assigned.includes(at) ? at : assigned[0] ?? 'asks';
  }

  stationPeople(station) {
    if (station === 'build' && this.openLanes != null) return [...this.visibleBuildSeats().keys()];
    const current = this.tools.stations[station];
    if (current && this.run.mode === 'live') return current.map(holder => holder.actor_id);
    return [...(this.seats.get(station)?.keys() ?? [])];
  }

  stationTally(station, actor) {
    if (this.run.mode !== 'live') return null;
    const fromLane = station === 'build' && this.openLanes != null;
    if (fromLane) {
      const actors = this.stationPeople(station);
      if (!actor && actors.length === 1) [actor] = actors;
      if (!actors.includes(actor)) return null;
    } else if (!actor && this.tools.stations[station]?.length === 1) {
      actor = this.tools.stations[station][0].actor_id;
    }
    const hasActivity = this.tools.commands.has(actor) || this.tools.turns.has(actor);
    return this.members.has(actor) || hasActivity ? this.tools.tally(station, actor, { fromLane }) : null;
  }

  paint() {
    if (this.doc.hidden) return;
    const width = this.host.clientWidth;
    if (!width) return;
    const now = this.win.performance.now();
    this.run.advance(now, this.motion.matches);
    const rosters = Object.fromEntries(Object.keys(STATIONS).map(key => {
      const actors = this.stationPeople(key);
      const current = this.run.mode === 'live' && Object.hasOwn(this.tools.stations, key);
      return [key, {
        actors, shown: current ? actors.slice(0, 2) : actors, extra: current ? Math.max(0, actors.length - 2) : 0,
        stride: current && actors.length > 1 ? HOLDER_ROW : 14,
      }];
    }));
    const { boxes, compact, height } = layout(width, Object.fromEntries(Object.entries(rosters).map(
      ([key, roster]) => [key, roster.stride * roster.shown.length + (roster.extra ? 14 : 0)])));
    const scale = Math.min(this.win.devicePixelRatio || 1, 2);
    const pixels = [Math.round(width * scale), Math.round(height * scale)];
    if (this.canvas.width !== pixels[0] || this.canvas.height !== pixels[1]) {
      [this.canvas.width, this.canvas.height] = pixels;
      this.canvas.style.height = `${height}px`;
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const style = this.win.getComputedStyle(this.host);
    const css = name => style.getPropertyValue(name).trim();
    const theme = {
      paper: css('--work-paper'), station: css('--work-station'), tray: css('--work-tray'),
      live: css('--work-live'), ink: css('--ink'), muted: css('--muted'), edge: css('--work-edge'),
      track: css('--work-track'), hold: css('--work-hold'), gold: css('--work-gold'),
      message: css('--work-message'), dossier: css('--work-dossier'),
      page: css('--work-page'), pageEdge: css('--work-page-edge'),
      ball: css('--work-ball'), human: css('--accent'), item: css('--work-item'),
      itemInk: css('--work-item-ink'), goldInk: css('--work-gold-ink'),
      red: css('--work-red'), green: css('--work-green'),
      tools: Object.fromEntries(TOOL_KINDS.map(([kind]) => [kind, css(`--work-tool-${kind}`)])),
      palette: PALETTE[this.dark.matches ? 'dark' : 'light'],
    };
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.fillStyle = theme.paper;
    ctx.fillRect(0, 0, width, height);
    for (const [a, b] of TRACKS) track(ctx, boxes[a], boxes[b], compact, false, theme);
    track(ctx, boxes.audit, boxes.build, compact, true, theme);
    if (this.motion.matches) this.tools.stopSparks();
    else if (!this.run.paused) this.tools.advance(now);
    for (const [mode, button] of this.buttons) {
      const active = mode === 'pause' ? this.run.paused : !this.run.paused && this.run.mode === mode;
      if (button.getAttribute('aria-pressed') !== String(active)) button.setAttribute('aria-pressed', active);
    }
    if (!this.motion.matches && this.run.flash) {
      const { at, remaining } = this.run.flash;
      const { x, y, w, h } = boxes[at];
      ctx.globalAlpha = Math.min(1, remaining / 400);
      rounded(ctx, { x: x - 4, y: y - 4, w: w + 8, h: h + 8 }, at === 'audit' ? 26 : 14, null,
        at === 'audit' ? theme.red : theme.gold, 3);
      ctx.globalAlpha = 1;
    }
    const descriptions = [];
    this.toolHits = [];
    for (const [key, title] of Object.entries(STATIONS)) {
      const { actors, shown, extra, stride } = rosters[key], box = boxes[key];
      const seated = shown.map(actor => this.seat(actor, theme));
      const ring = (now - (this.rings.get(key) ?? -CATCH_MS)) / CATCH_MS;
      if (ring >= 1) this.rings.delete(key);
      const arrival = 1 - (this.run.messagePulses.get(key) ?? 0) / MESSAGE_PULSE_MS;
      station(ctx, box, title, seated, stride, extra, this.motion.matches ? -1 : Math.min(ring, arrival), theme);
      if (stride === HOLDER_ROW) for (const [index, actor] of shown.entries()) {
        const tally = this.stationTally(key, actor);
        if (!tally) continue;
        const y = box.y + 46 + index * stride;
        toolBar(ctx, box.x + 26, y, box.w - 39, tally, theme);
        this.toolHits.push({ x: box.x + 12, y: y - 20, w: box.w - 24, h: stride - 2, station: key, actor });
      }
      const tally = this.stationTally(key);
      if (tally) {
        toolStrip(ctx, box, tally, theme);
        this.toolHits.push({ ...box, h: box.h + 32, station: key, actor: shown[0] });
      }
      descriptions.push(actors.length ? `${title} (${actors.map(actor => this.members.get(actor)?.name ?? actor).join(', ')})` : title);
    }
    for (const [key, title] of [['dossiers', 'Dossiers'], ['notebook', 'Notebook']]) {
      const box = boxes[key];
      rounded(ctx, box, 10, theme.tray, theme.edge);
      label(ctx, title, box.x + 12, box.y + 23, box.w - 24, theme.ink, true);
      descriptions.push(`${title} · ${this.run.shelves[key].length}`);
    }
    const owner = this.members.get(this.owner)?.name;
    const tops = {};
    const trayCounts = {};
    const replay = this.run.mode === 'replay';
    const positions = new Map();
    for (const [number, place] of this.run.positions) {
      if (!positions.has(place.at)) positions.set(place.at, []);
      positions.get(place.at).push({ number, held: place.held });
    }
    for (const key of TRAYS) {
      const count = replay
        ? key === 'live' ? this.run.releaseDepth : positions.get(key)?.length ?? 0
        : this.counts[key] ?? 0;
      const places = key === 'next' && owner ? `${owner} places` : null;
      const title = `${TRAY_NAMES[key]}${places ? ' · ' + places : ''} · ${count}`;
      trayCounts[key] = count;
      tops[key] = tray(ctx, boxes[key], TRAY_NAMES[key], count, key === 'live', theme, places);
      descriptions.push(title);
    }
    this.hits = [];
    const hit = (kind, id, point, radius) => this.hits.push({ kind, id, ...point, radius });
    runBalls(ctx, this.run, positions, boxes, tops, compact ? 7 : 8, this.counts, theme, hit, this.motion.matches);
    writingBalls(ctx, this.run, boxes, theme, hit);
    if (!this.motion.matches && !this.run.paused) {
      if (this.run.mode === 'live') toolSparks(ctx, this.tools.sparks, now, boxes, actor => this.stationFor(actor), theme);
    }
    if (this.pointerPoint && !this.pointerPoint.tap) this.pointAt(this.pointerPoint);
    this.showDetail();
    this.showReading(positions, trayCounts);
    const description = descriptions.join('. ');
    if (this.canvas.getAttribute('aria-label') !== description) this.canvas.setAttribute('aria-label', description);
    if ((this.rings.size || this.run.animating || !this.run.paused && this.tools.active) && !this.frame && !this.motion.matches) this.frame = this.win.requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }
}

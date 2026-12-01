import { AGENT_PALETTE, agentColor } from './author-colors.mjs';
import { readFailure } from './freshness.mjs';

const STATIONS = {
  asks: 'Asks', design: 'Design', triage: 'Triage', filing: 'Filing',
  build: 'Build', preview: 'Preview', audit: 'Audit',
};
const TRAYS = ['later', 'next', 'wait', 'live'];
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
const LOOKBACK = 6 * 60 * 60 * 1000;
const WINDOW = 24 * 60 * 60 * 1000;
const CATCH_MS = 600;

function layout(width, seats) {
  const compact = width < 700;
  const rows = Math.max(3, ...[...seats.values()].map(list => list.size));
  const room = 1 + (rows - 3) * .16;
  const box = (x, y, w, h) => ({ x: x * width - w / 2, y: y * room, w, h });
  const pill = (key, x, y) => box(x, y, compact ? 128 : 132, Math.max(68, (seats.get(key)?.size ?? 0) * 14 + 40));
  const tray = (x, y) => box(x, y, compact ? 130 : 148, 82);
  const shelf = (x, y) => box(x, y, 116, 38);
  const boxes = compact ? {
    asks: pill('asks', .32, 24), design: pill('design', .27, 128), triage: pill('triage', .27, 228),
    dossiers: shelf(.74, 152), notebook: shelf(.74, 252), filing: pill('filing', .38, 333),
    later: tray(.27, 435), next: tray(.73, 465), build: pill('build', .68, 570),
    preview: pill('preview', .29, 670), audit: pill('audit', .68, 769), wait: tray(.53, 874), live: tray(.53, 987),
  } : {
    asks: pill('asks', .14, 34), design: pill('design', .14, 145), triage: pill('triage', .14, 253),
    dossiers: shelf(.108, 357), notebook: shelf(.184, 419), filing: pill('filing', .36, 202),
    later: tray(.35, 365), next: tray(.56, 365), build: pill('build', .57, 202),
    preview: pill('preview', .70, 65), audit: pill('audit', .79, 202), wait: tray(.77, 378), live: tray(1, 240),
  };
  let height = Math.ceil((compact ? 1094 : 485) * room);
  if (!compact) {
    const { audit, wait, live } = boxes;
    live.x = width - live.w - 8;
    if (live.x < audit.x + audit.w + 8) live.y = Math.max(live.y, audit.y + audit.h + 12);
    if (live.x < wait.x + wait.w + 24) wait.y = Math.max(wait.y, live.y + live.h + 24);
    height = Math.max(height, Math.ceil(wait.y + wait.h + 25));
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

function label(ctx, value, x, y, maxWidth, color, bold = false) {
  ctx.font = `${bold ? 'bold 11px' : '10px'} system-ui, sans-serif`;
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
  const x = source.x + source.w / 2, y = source.y + source.h / 2;
  const toX = destination.x + destination.w / 2, toY = destination.y + destination.h / 2;
  const bend = compact ? [x, toY] : [(x + toX) / 2, held ? y + 150 : (y + toY) / 2 - 25];
  if (held && compact) {
    bend[0] = Math.max(x, toX) + 120;
    bend[1] = (y + toY) / 2;
  }
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(...bend, toX, toY);
  ctx.setLineDash(held ? [6, 7] : []);
  ctx.lineCap = 'round';
  ctx.lineWidth = 4;
  ctx.strokeStyle = held ? theme.hold : theme.track;
  ctx.stroke();
  ctx.setLineDash([]);
}

function station(ctx, box, name, seats, ring, theme) {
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
    const line = y + 40 + index * 14;
    dot(ctx, x + 17, line - 3, 3, seat.color);
    label(ctx, seat.name, x + 26, line, w - 37, theme.muted);
  }
}

function tray(ctx, box, name, count, across, live, theme, places) {
  const { x, y, w } = box;
  rounded(ctx, box, 10, live ? theme.live : theme.tray, live ? theme.gold : theme.edge, live ? 2 : 1);
  const full = `${name}${places ? ' · ' + places : ''} · ${count}`;
  ctx.font = 'bold 11px system-ui, sans-serif';
  const wrapped = places && ctx.measureText(full).width > w - 22;
  label(ctx, wrapped ? `${name} · ${count}` : full, x + 11, y + 21, w - 22, theme.ink, true);
  if (wrapped) label(ctx, places, x + 11, y + 34, w - 22, theme.muted);
  const ballTop = wrapped ? 48 : 37;
  const ballRow = wrapped ? 13 : 15;
  const shown = Math.min(count, across * 3);
  for (let index = 0; index < shown; index++) {
    const cx = x + 16 + index % across * 15;
    const cy = y + ballTop + Math.floor(index / across) * ballRow;
    dot(ctx, cx, cy, 4, live ? theme.gold : theme.ball);
  }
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
      seats.push(['audit', item.author_id, item.sent_ms, item.seq]);
    } else if (!ask.blocks && ask.attachments.some(file => file.content_type?.startsWith('image/'))) {
      seats.push(['preview', item.author_id, item.sent_ms, item.seq]);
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
    host.append(this.canvas, this.message);
    this.counts = {};
    this.members = new Map();
    this.seats = new Map();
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
    clearTimeout(this.timer);
    this.reading?.abort();
    this.reading = null;
    this.win.cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.rings.clear();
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
    this.seats.clear();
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
    if (caught && !this.motion.matches) {
      this.rings.set(station, this.win.performance.now());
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
      }
      if (!this.scope) {
        this.message.textContent = 'No release pipeline is available here.';
        this.paint();
        return;
      }
      const scoped = (name, args) => get(name, { ...args, workspace_id: this.scope });
      const expired = this.cursor && now >= this.cursor.window.until_ms;
      if (expired) {
        this.cursor = null;
        this.caughtAfter = null;
      }
      const events = await scoped('pipeline_events', {
        limit: 60, ...(this.cursor ? { cursor: this.cursor } : { window: { from_ms: now - LOOKBACK, until_ms: now + WINDOW } }),
      });
      if (read.signal.aborted) return;
      if (!this.lastSnapshot || events.items.length || now - this.lastSnapshot >= 30000) {
        const pipeline = await scoped('pipeline', { section: 'now', limit: 1 });
        if (read.signal.aborted) return;
        if (!pipeline.pipeline?.enabled || !pipeline.pipeline.ships_in_releases) {
          this.clearScope();
          return;
        }
        this.owner = pipeline.pipeline.owner;
        this.counts.later = pipeline.counts.later ?? 0;
        this.counts.next = pipeline.counts.next ?? 0;
        this.counts.wait = pipeline.facts.approved_waiting.length;
        this.lastSnapshot = now;
        for (const piece of pipeline.pieces) {
          if (piece.topic?.id && !this.topics.has(piece.topic.id)) {
            this.topics.set(piece.topic.id, { id: piece.id, ms: piece.started?.ms ?? now });
          }
          if (piece.started) this.record('build', piece.started.by, piece.started.ms);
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
      if (!this.members.size) {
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
      for (const event of events.items) {
        if (event.kind === 'filed') this.record('filing', event.by, event.ms);
        if (event.kind === 'build') this.record('build', event.by, event.ms);
        if (event.kind === 'release' && event.deployed_ms >= this.liveAt) {
          this.liveAt = event.deployed_ms;
          this.counts.live = event.items.length;
        }
        if (event.topic_id) {
          const previous = this.topics.get(event.topic_id);
          if (!previous || event.ms > previous.ms) {
            const through = previous?.id === event.piece_id ? previous.through : null;
            this.topics.set(event.topic_id, { id: event.piece_id, ms: event.ms, through });
          }
        }
      }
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

  seat(actor, theme) {
    const member = this.members.get(actor);
    const color = member?.kind === 'human' ? null : this.choices?.get(actor) ?? agentColor(actor);
    return { name: member?.name ?? actor, color: colorFor(theme.palette, color, theme.human) };
  }

  paint() {
    if (this.doc.hidden) return;
    const width = this.host.clientWidth;
    if (!width) return;
    const { boxes, compact, height } = layout(width, this.seats);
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
      ball: css('--work-ball'), human: css('--accent'),
      palette: PALETTE[this.dark.matches ? 'dark' : 'light'],
    };
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.fillStyle = theme.paper;
    ctx.fillRect(0, 0, width, height);
    for (const [a, b] of TRACKS) track(ctx, boxes[a], boxes[b], compact, false, theme);
    track(ctx, boxes.audit, boxes.build, compact, true, theme);
    const now = this.win.performance.now();
    const descriptions = [];
    for (const [key, title] of Object.entries(STATIONS)) {
      const seated = [...(this.seats.get(key)?.keys() ?? [])].map(actor => this.seat(actor, theme));
      const ring = (now - (this.rings.get(key) ?? -CATCH_MS)) / CATCH_MS;
      if (ring >= 1) this.rings.delete(key);
      station(ctx, boxes[key], title, seated, this.motion.matches ? -1 : ring, theme);
      descriptions.push(seated.length ? `${title} (${seated.map(seat => seat.name).join(', ')})` : title);
    }
    for (const [key, title] of [['dossiers', 'Dossiers'], ['notebook', 'Notebook']]) {
      const box = boxes[key];
      rounded(ctx, box, 10, theme.tray, theme.edge);
      label(ctx, title, box.x + 12, box.y + 23, box.w - 24, theme.ink, true);
      descriptions.push(title);
    }
    const owner = this.members.get(this.owner)?.name;
    const names = { later: 'Later', next: 'Next', wait: 'Wait', live: 'Live' };
    for (const key of TRAYS) {
      const count = this.counts[key] ?? 0;
      const places = key === 'next' && owner ? `${owner} places` : null;
      const title = `${names[key]}${places ? ' · ' + places : ''} · ${count}`;
      tray(ctx, boxes[key], names[key], count, compact ? 7 : 8, key === 'live', theme, places);
      descriptions.push(title);
    }
    const description = descriptions.join('. ');
    if (this.canvas.getAttribute('aria-label') !== description) this.canvas.setAttribute('aria-label', description);
    if (this.rings.size && !this.frame && !this.motion.matches) this.frame = this.win.requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }
}

import { creditedActor } from './message-attribution.mjs';
// Pipeline records determine the order and the item numbers. The extra legs
// through Preview and Audit are the canvas path for a recorded Review.
const SPEED = 4;
const MOVE_MS = 720;
const GATHER_MS = 480;
const MAX_IDLE = 280;
const WRITING_MS = 480;
export const SHELF_LIMIT = 24;
export const MESSAGE_PULSE_MS = 420;
const WORK = new Set(['build', 'preview', 'audit', 'wait']);
const QUEUES = ['later', 'next'];

export function workDay(ms) {
  const day = new Date(ms);
  return day.setHours(0, 0, 0, 0);
}

export function arcPoint(from, to, progress) {
  const t = progress * progress * (3 - 2 * progress);
  const rest = 1 - t;
  const lift = Math.max(40, Math.min(90, Math.hypot(to.x - from.x, to.y - from.y) * .35));
  return {
    x: rest * from.x + t * to.x,
    y: rest * from.y + t * to.y - 4 * rest * t * lift,
  };
}

function steps(event, positions) {
  const items = event.items;
  const laneActor = event.lane_actor_id ?? (event.kind === 'build' ? creditedActor(event) : null);
  const move = (from, to, flags = {}) => ({
    from, to, items, pieceId: event.piece_id, ms: MOVE_MS,
    ...(to === 'build' && laneActor ? { laneActor } : {}), ...flags,
  });
  switch (event.kind) {
    case 'filed': {
      if (event.section === 'later' || event.section === 'next') return [move('filing', event.section)];
      return [];
    }
    case 'moved':
      return [move('later', 'next')];
    case 'build':
      return [move('next', 'build', { items: items.filter(number => {
        const previous = positions.get(number);
        return previous?.at !== 'build' || (event.piece_id && previous.pieceId !== event.piece_id) ||
          (laneActor && previous.laneActor !== laneActor);
      }) })];
    case 'review':
    case 'reviewing': {
      const toPreview = items.filter(number => !['preview', 'audit'].includes(positions.get(number)?.at));
      const toAudit = items.filter(number => positions.get(number)?.at !== 'audit');
      const review = [
        move('build', 'preview', { items: toPreview }),
        move('preview', 'audit', { items: toAudit }),
      ];
      if (event.kind === 'reviewing') return review;
      if (event.outcome === 'held') return [...review, move('audit', 'build', { held: true, flash: 'audit' })];
      return [...review, move('audit', 'wait')];
    }
    case 'wait':
      return [move('audit', 'wait', { items: items.filter(number => positions.get(number)?.at !== 'wait') })];
    case 'release':
      return [
        move('wait', 'wait', { gather: true, release: event.release, ms: GATHER_MS }),
        move('wait', 'live', { items: [], release: event.release, depth: items.length, flash: 'live' }),
      ];
    case 'message':
      return [{ writing: event, items: [], ms: WRITING_MS }];
    case 'dossier':
    case 'page':
      return [{ writing: event, to: event.kind === 'dossier' ? 'dossiers' : 'notebook', items: [], ms: WRITING_MS }];
    default:
      return [];
  }
}

export class WorkRun {
  constructor(stationFor = () => 'asks') {
    this.stationFor = stationFor;
    this.mode = 'replay';
    this.paused = false;
    this.resetDay();
  }

  resetDay() {
    this.history = [];
    this.records = new Map();
    this.resetTotals();
    this.positions = new Map();
    this.shelves = { dossiers: [], notebook: [] };
    this.messagePulses = new Map();
    this.snapshot = new Map();
    this.snapshotRevision = this.eventRevision = undefined;
    this.release = this.latestRelease = null;
    this.index = 0;
    this.legs = [];
    this.active = null;
    this.flash = null;
    this.lastEvent = null;
    this.idle = 0;
    this.phase = this.releaseDepth = 0;
    this.ready = this.drained = this.catchUp = this.alignPending = false;
    this.suspend();
  }

  resetTotals() {
    this.totals = { message: 0, dossier: 0, page: 0, release: 0 };
    this.itemNumbers = new Set();
    this.holdCounts = new Map();
  }

  count(record) {
    if (Object.hasOwn(this.totals, record.kind)) this.totals[record.kind]++;
    if (record.kind === 'message' || record.kind === 'dossier' || record.kind === 'page') return;
    for (const number of record.items) {
      this.itemNumbers.add(number);
      if (record.kind === 'review' && record.outcome === 'held') {
        this.holdCounts.set(number, (this.holdCounts.get(number) ?? 0) + 1);
      }
    }
  }

  suspend() {
    this.lastPaint = null;
  }

  receive(items, more, visibleSince, revision, visibleUntimed = false) {
    this.eventRevision = revision;
    for (const record of items) {
      if (this.records.has(record.id)) continue;
      this.records.set(record.id, record);
      const visible = record.ms == null ? visibleUntimed : record.ms >= visibleSince;
      this.history.push({ record, visible: this.ready && visible });
      this.alignPending = true;
    }
    this.drained = !more;
    this.ready ||= this.drained;
  }

  setSnapshot(pieces, latestRelease, queues, revision, openLanes) {
    const positions = new Map();
    for (const at of QUEUES) for (const number of queues?.[at] ?? []) {
      positions.set(number, { at, held: false });
    }
    for (const piece of pieces) {
      const stage = piece.stage?.stage_id;
      const at = stage === 'review' ? 'audit' : stage;
      if (!WORK.has(at)) continue;
      const held = piece.stages_so_far?.some(entry =>
        entry.stage_id === 'review' && ['held', 'sent back'].includes(entry.left_outcome)) ?? false;
      const laneActor = openLanes?.get(piece.id)?.actor_id;
      for (const number of piece.items) positions.set(number, { at, held, pieceId: piece.id,
        ...(laneActor ? { laneActor } : {}) });
    }
    this.snapshot = positions;
    this.snapshotRevision = revision;
    this.latestRelease = latestRelease;
    this.queuesKnown = Boolean(queues);
    this.alignPending = true;
  }

  choose(mode) {
    if (mode === 'pause') {
      this.paused = !this.paused;
      this.suspend();
      return;
    }
    this.paused = false;
    this.suspend();
    if (mode === 'replay') {
      this.positions.clear();
      this.resetTotals();
      this.shelves.dossiers.length = this.shelves.notebook.length = 0;
      this.messagePulses.clear();
      this.release = null;
      this.releaseDepth = this.index = 0;
      this.legs = [];
      this.active = this.flash = this.lastEvent = null;
      this.idle = 0;
      this.catchUp = false;
    } else if (this.mode === 'replay') {
      // Live catches up to the end of the recorded stream immediately.
      this.catchUp = true;
      this.idle = 0;
    }
    this.mode = mode;
    this.alignPending = true;
  }

  apply(leg, animate = false) {
    if (leg.writing) {
      if (leg.writing.kind === 'message') {
        if (animate) for (const station of leg.destinations) this.messagePulses.set(station, MESSAGE_PULSE_MS);
      } else {
        const shelf = this.shelves[leg.to];
        if (shelf.length === SHELF_LIMIT) shelf.shift();
        shelf.push(leg.writing.id);
      }
    } else if (leg.gather) {
      for (const number of leg.items) this.positions.delete(number);
    } else if (leg.release != null) {
      this.release = leg.release;
      this.releaseDepth = leg.depth;
      if (animate) this.flash = { at: 'live', remaining: 560 };
    } else {
      for (const number of leg.items) {
        const prior = this.positions.get(number);
        const held = leg.held || prior?.held || false;
        const pieceId = leg.pieceId ?? prior?.pieceId;
        const laneActor = leg.laneActor ?? (pieceId === prior?.pieceId ? prior?.laneActor : null);
        this.positions.set(number, { at: leg.to, held, pieceId,
          ...(laneActor ? { laneActor } : {}) });
      }
    }
  }

  align(animate) {
    const previous = this.positions;
    const positions = new Map();
    for (const [number, place] of previous) {
      if (!this.snapshot.has(number) && !WORK.has(place.at) && !this.queuesKnown) {
        positions.set(number, place);
      }
    }
    const reviewing = [];
    for (const [number, { at, held, pieceId, laneActor }] of this.snapshot) {
      const place = previous.get(number);
      if (animate && at === 'audit' && place?.at === 'build') {
        reviewing.push(number);
        positions.set(number, { ...place, pieceId });
      } else positions.set(number, { at, held: held || place?.held || false, pieceId, ...(laneActor ? { laneActor } : {}) });
    }
    this.positions = positions;
    if (reviewing.length) this.legs = steps({ kind: 'reviewing', items: reviewing }, this.positions);
    this.release = this.latestRelease ?? this.release;
  }

  advance(now, reduced) {
    const elapsed = this.lastPaint == null ? 0 : Math.min(80, Math.max(0, now - this.lastPaint));
    this.lastPaint = now;
    if (this.paused || !this.ready) return;
    this.phase += elapsed;
    if (this.flash) {
      this.flash.remaining -= elapsed;
      if (this.flash.remaining <= 0 || reduced || this.catchUp) this.flash = null;
    }
    for (const [station, remaining] of this.messagePulses) {
      if (remaining <= elapsed || reduced || this.catchUp) this.messagePulses.delete(station);
      else this.messagePulses.set(station, remaining - elapsed);
    }
    let budget = elapsed;
    // Unanimated records can settle in one paint. Each animated leg gets
    // its own time, even when a read leaves a batch ready together.
    for (;;) {
      if (this.active) {
        this.active.elapsed += budget;
        if (!reduced && !this.catchUp && this.active.elapsed < this.active.duration) return;
        budget = Math.max(0, this.active.elapsed - this.active.duration);
        this.apply(this.active, !reduced && !this.catchUp);
        this.active = null;
      }
      if (this.idle > 0 && !reduced && !this.catchUp) {
        this.idle -= budget;
        if (this.idle > 0) return;
        budget = -this.idle;
      }
      if (this.legs.length) {
        const leg = this.legs.shift();
        if (!leg.items.length && leg.release == null && !leg.writing) continue;
        if (reduced || this.catchUp || this.skip) {
          this.apply(leg);
          continue;
        }
        if (leg.writing?.kind === 'message') {
          leg.destinations = [...new Set(leg.writing.addressees.map(this.stationFor))];
        } else if (leg.writing?.kind === 'dossier') {
          leg.from = this.stationFor(creditedActor(leg.writing));
        }
        if (leg.flash === 'audit') this.flash = { at: 'audit', remaining: 560 };
        this.active = { ...leg, elapsed: 0, duration: leg.ms / (this.mode === 'replay' ? SPEED : 1) };
        continue;
      }
      if (this.index < this.history.length) {
        const { record, visible } = this.history[this.index++];
        this.count(record);
        if (record.kind === 'message' && !record.addressees.length) continue;
        this.skip = this.mode === 'live' && !visible;
        this.idle = this.mode === 'replay' && record.ms != null && this.lastEvent != null
          ? Math.min(MAX_IDLE, Math.max(0, (record.ms - this.lastEvent) / SPEED)) : 0;
        if (record.ms != null) this.lastEvent = record.ms;
        this.legs = steps(record, this.positions);
        continue;
      }
      if (!this.drained) return;
      this.mode = 'live';
      this.catchUp = false;
      this.skip = false;
      if (this.alignPending && this.snapshotRevision === this.eventRevision) {
        this.alignPending = false;
        this.align(!reduced);
      }
      if (!this.legs.length) return;
    }
  }

  get animating() {
    if (this.paused || !this.ready) return false;
    return Boolean(this.active || this.flash || this.messagePulses.size || this.legs.length || this.index < this.history.length ||
      [...this.positions.values()].some(place => place.at === 'build'));
  }
}

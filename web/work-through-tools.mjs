import { creditedActor } from './message-attribution.mjs';
export const TOOL_KINDS = [
  ['shell', 'Shell'], ['edit', 'Edits'], ['read', 'Reads'],
  ['web', 'Web'], ['mcp', 'MCP'], ['theseus', 'Theseus'],
];

export const SPARK_MS = 1200;
const SPARK_SPACING = 120;
const MAX_PENDING = 120;

function categories(kinds) {
  return TOOL_KINDS.map(([kind, name]) => [kind, name, kinds?.[kind] ?? 0]);
}

function burst(by, kinds) {
  const counts = categories(kinds);
  const largest = Math.max(...counts.map(([, , count]) => count));
  return { by, kinds: counts.filter(([, , count]) => count > 0)
    .map(([kind, , count]) => [kind, Math.max(1, Math.round(10 * count / Math.max(largest, 10)))]) };
}

export class StationTools {
  constructor() {
    this.turns = new Map();
    this.commands = new Map();
    this.stations = {};
    this.stopSparks();
  }

  stopSparks() {
    this.pendingCommands = [];
    this.pendingTurns = [];
    this.sparks = [];
    this.nextCommand = 0;
  }

  resetDay() {
    this.commands.clear();
    this.stopSparks();
  }

  receive(events, turns, animate) {
    for (const event of events) {
      const by = creditedActor(event);
      this.commands.set(by, (this.commands.get(by) ?? 0) + 1);
      if (animate && this.pendingCommands.length < MAX_PENDING) this.pendingCommands.push(by);
    }
    const latest = new Map(turns.map(turn => [turn.by, turn]));
    if (animate) {
      for (const turn of latest.values()) {
        if (this.turns.get(turn.by)?.id !== turn.id) this.pendingTurns.push(burst(turn.by, turn.kinds));
      }
    }
    this.turns = latest;
  }

  get active() {
    return Boolean(this.sparks.length || this.pendingTurns.length || this.pendingCommands.length);
  }

  advance(now) {
    this.sparks = this.sparks.filter(spark => now - spark.started < SPARK_MS);
    for (const turn of this.pendingTurns) {
      if (turn.kinds.length) this.sparks.push({ ...turn, started: now });
    }
    this.pendingTurns.length = 0;
    if (this.pendingCommands.length && now >= this.nextCommand) {
      this.sparks.push({ by: this.pendingCommands.shift(), kinds: [['theseus', 1]], started: now });
      this.nextCommand = now + SPARK_SPACING;
    }
  }

  tally(station, actor, { fromLane = false } = {}) {
    const holders = this.stations[station] ?? [];
    let seat = actor ? holders.find(holder => holder.actor_id === actor)
      : holders.length === 1 ? holders[0] : null;
    if (!seat && actor && fromLane) {
      seat = Object.values(this.stations).flat().find(holder => holder.actor_id === actor);
      if (!seat && (this.commands.has(actor) || this.turns.has(actor))) {
        seat = { actor_id: actor, hosted: this.turns.has(actor) };
      }
    }
    if (!seat) return null;
    if (!seat.hosted) {
      const count = this.commands.get(seat.actor_id) ?? 0;
      const known = `${count} Theseus ${count === 1 ? 'command' : 'commands'}`;
      return {
        segments: [['theseus', count > 0 ? .42 : 0]], unknown: true,
        lines: [`${known} ·`, 'built-ins unknown'],
        detail: `${known} · built-ins unknown`,
      };
    }
    const turn = this.turns.get(seat.actor_id);
    if (!turn) return null;
    const counts = categories(turn.kinds);
    const total = counts.reduce((sum, [, , count]) => sum + count, 0);
    const text = `${total} tool ${total === 1 ? 'call' : 'calls'} last turn`;
    const groups = counts.filter(([, , count]) => count);
    return {
      segments: groups.map(([kind, , count]) => [kind, count / total]),
      unknown: false, lines: [text],
      detail: [text, ...groups.map(([, name, count]) => `${count} ${count === 1 && ['Edits', 'Reads'].includes(name) ? name.slice(0, -1).toLowerCase() : name.toLowerCase()}`)].join(' · '),
    };
  }
}

import { actorName } from './actor-names.mjs';
import { shownTime, datedTime } from './times.mjs';
import { feedLost } from './health-light.mjs';
import { roleChips } from './role-chips.mjs';

// The Health page (docs/health.md): what is wrong, in plain words at the top,
// then one line each for the agent runner, the server, every agent, the Mac
// and the latest release, each opening in place for its details. Every line
// is read from the health view; the page reads it again on every commit and
// keeps what it said when a read fails.

const count = n => Number(n).toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const list = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
const at = (ms, now) => shownTime(ms, now);
const faultWords = fault => fault ? ` (${fault.exception_class}: ${fault.message})` : '';
const WRITE_CATEGORY = Object.freeze({ command: 'Core command', read_exposure: 'Read exposure', runner: 'Runner state update' });
const lockDuration = value => value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${value} ms`;
const readsTurnedAway = n => plural(n, 'read turned away', 'reads turned away');
const SIGNAL_RETRY = 'Signal refused it. It tries again by itself, waiting longer each time, up to an hour.';
const signalUnconfirmed = name =>
  `Signal didn't say whether it arrived, so it isn't sent again, in case it reaches ${name} twice. ` +
  `If it isn't on ${name}'s phone, check the board for the question or current Health.`;
// Agents whose failures began this close together began failing for one reason.
const TOGETHER_MS = 2 * 60 * 1000;

// Why the runner ended or paused, and why a wake did not get through, are
// Core's words (runner.why, failing.why; health.py), so the page, the agent
// command line and the notices posted to the team all say the same.
const ROUTE = { codex_queue: "the Codex app's queue", codex_hosted: 'a Codex turn this Theseus hosts', other: 'a route of its own' };

// Whether the Mac's 1-minute load is above its core count; never when either could not be read.
const overloaded = machine => Boolean(machine?.load && machine.cpus && machine.load[0] > machine.cpus);

// A health answer the page can say anything from: what is red, the runner and
// the agents. Anything else is a read that failed, never "nothing is wrong".
export function readable(answer) {
  return Array.isArray(answer?.red) && typeof answer.runner === 'object' && answer.runner !== null && Array.isArray(answer.agents);
}

// How the runner stands, as a phrase after "The agent runner".
export function runnerPhrase(runner, now) {
  const since = Number.isInteger(runner.since_ms) ? at(runner.since_ms, now) : null;
  if (runner.live) return Number.isInteger(runner.started_ms) ? `has been running since ${at(runner.started_ms, now)}` : 'is running';
  if (runner.state === 'paused') return `has been paused${since ? ` since ${since}` : ''} because ${runner.why ?? 'of a reason it did not record'}${faultWords(runner.fault)}`;
  if (runner.state === 'stopped') return `was stopped${since ? ` at ${since}` : ''} and has not come back`;
  if (runner.state === 'exited') return `${runner.why ?? 'ended'}${since ? ` at ${since}` : ''} and has not come back`;
  if (runner.state === 'unrenewed') return `stopped answering${since ? ` at ${since}` : ''}`;
  return 'has never run here';
}

// How the run before this one ended, as "after it was stopped at 2:30 PM".
function priorPhrase(prior, now) {
  const when = Number.isInteger(prior.ended_ms) ? ` at ${at(prior.ended_ms, now)}` : '';
  if (prior.state === 'paused') return `after a pause${when} because ${prior.why ?? 'of a recorded reason'}${faultWords(prior.fault)}`;
  if (prior.state === 'stopped') return `after it was stopped${when}`;
  if (prior.state === 'exited') return `after it ${prior.why ?? 'ended'}${when}`;
  if (prior.state === 'unrenewed') return `after it stopped answering${when}`;
  return '';
}

// "every wake since 8:27 PM failed", and why, in Core's words.
function failedPhrase(failing, now) {
  const since = Number.isInteger(failing.since_ms) ? ` since ${at(failing.since_ms, now)}` : '';
  return failing.outcome === 'error' ? `every wake${since} failed` : `no wake${since} has got through`;
}
const why = failing => `Why: ${failing.why}.`;

function quotaSeats(seats) {
  return seats.length > 2 ? `${seats.slice(0, 2).join(', ')} +${seats.length - 2}` : list(seats);
}

function quotaSummary(quota, now) {
  if (quota.status === 'reached') return `Quota reached · resets at ${datedTime(quota.resumes_ms)}`;
  if (quota.status === 'unavailable') return 'No recent quota reading';
  if (!Number.isInteger(quota.runs_out_ms)) return 'No run-out estimate yet';
  return quota.runs_out_ms <= now
    ? `May have run out at ${datedTime(quota.runs_out_ms)}`
    : `Estimated to run out at ${datedTime(quota.runs_out_ms)}`;
}

function quotaWindow(minutes) {
  if (minutes % 1440 === 0) return `${minutes / 1440}-day window`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour window`;
  return `${minutes}-minute window`;
}

function quotaWarning(quota) {
  return quota.status === 'reached' || quota.status === 'warning';
}

function signalRecipients(answer) {
  const signal = answer.owner_signal;
  return signal?.recipients ?? (signal ? [{ ...signal, recipient: 'tony', name: 'Tony' }] : []);
}

function waitingLine(key, label, report, link, moreWords) {
  const { items, more } = report;
  const summary = more ? `At least ${count(items.length + 1)} waiting on agents` : `${count(items.length)} waiting on agents`;
  return { group: 'Theseus', key, label, summary, links: items.map(link),
    details: more ? [moreWords] : [], bad: true };
}

function mailWatcherPhrase(watcher, now) {
  if (watcher.state === 'watching') return `Running since ${at(watcher.started_ms, now)}`;
  if (watcher.state === 'retrying') return `Retrying since ${at(watcher.since_ms, now)}`;
  if (watcher.state === 'starting') return `Starting since ${at(watcher.started_ms, now)}`;
  return [watcher.state === 'stopped' ? 'Stopped' : 'Failed', watcher.reason].filter(Boolean).join(' · ');
}

// What is wrong, as sentences, most urgent first; [] when nothing is.
// behind: the answer is from before the live feed last came back, and the read after it has not answered.
const externalDeliveryOverdue = agent => agent.external_delivery_overdue === true && Number.isInteger(agent.waiting_since_ms);

export function healthProblems(answer, { now, feed, behind = false } = {}) {
  const problems = [];
  const alert = answer.host_attention;
  if (alert) problems.push(`${alert.actor_id} · ${at(alert.set_ms, now)} — ${alert.text}`);
  const agents = answer.agents ?? [];
  const routedWaiting = agents.filter(agent => agent.route && agent.waiting > 0);
  // The Health link says it could not check, or is checking, by the same rules (health-light.mjs).
  if (feedLost(feed)) problems.push('This page has lost its live connection to the server, so what it shows may be out of date.');
  else if (behind) problems.push('This page is reading Health again now that its live connection is back, so what it shows may be out of date.');
  // Red is Core's one rule (answer.red), which the Health link reads too.
  const red = new Set(answer.red ?? []);
  if (red.has('runner')) {
    const waiting = routedWaiting.length ? ` ${plural(routedWaiting.length, 'agent has', 'agents have')} work waiting.` : '';
    problems.push(`The agent runner ${runnerPhrase(answer.runner, now)}, so no wakes are going out.${waiting}`);
  }
  for (const quota of answer.codex_quotas ?? []) {
    if (!quotaWarning(quota)) continue;
    const subject = `Codex quota for ${quotaSeats(quota.seats)}`;
    if (quota.status === 'reached') problems.push(`${subject} is used up until ${datedTime(quota.resumes_ms)}.`);
    else {
      const words = quota.runs_out_ms <= (now ?? answer.read_ms) ? 'may have run out at' : 'runs out around';
      problems.push(`${subject} ${words} ${datedTime(quota.runs_out_ms)}.`);
    }
  }
  if (answer.mail_watcher?.red) {
    const words = mailWatcherPhrase(answer.mail_watcher, now);
    problems.push(`Mail watcher: ${words.endsWith('.') ? words : words + '.'}`);
  }
  if (red.has('owner_signal')) {
    for (const { name, retrying, unconfirmed } of signalRecipients(answer)) {
      if (!retrying) continue;
      const retry = `${plural(retrying, 'message')} will try again`;
      const uncertain = unconfirmed ? `, and ${count(unconfirmed)} may not have arrived` : '';
      problems.push(`Signal to ${name}: ${retry}${uncertain}.`);
    }
  }
  problems.push(...(answer.connector_sign_in ?? []));
  // Agents that cannot be woken, grouped by when their failures began and why.
  const failing = agents.filter(agent => agent.failing).sort((a, b) => (a.failing.since_ms ?? 0) - (b.failing.since_ms ?? 0));
  const groups = [];
  for (const agent of failing) {
    const group = groups[groups.length - 1];
    if (group && Math.abs((agent.failing.since_ms ?? 0) - (group[0].failing.since_ms ?? 0)) <= TOGETHER_MS && (agent.failing.reason ?? agent.failing.outcome) === (group[0].failing.reason ?? group[0].failing.outcome)) group.push(agent);
    else groups.push([agent]);
  }
  for (const group of groups) {
    const many = group.length > 1, names = group.map(actorName).sort();
    const counts = group.map(agent => agent.failing.count), low = Math.min(...counts), high = Math.max(...counts);
    const times = low === high ? `${count(high)} ${high === 1 ? 'time' : 'times'}${many ? ' each' : ''}` : `${count(low)} to ${count(high)} times`;
    let words = `${list(names)} can't be woken: ${failedPhrase(group[0].failing, now)} (${times}). ${why(group[0].failing)}`;
    const waiting = group.filter(agent => agent.waiting > 0).sort((a, b) => b.waiting - a.waiting || a.actor_id.localeCompare(b.actor_id));
    if (waiting.length) {
      const [first, ...rest] = waiting;
      words += ` ${plural(first.waiting, 'message is', 'messages are')} waiting for ${actorName(first)}${rest.length ? `, ${list(rest.map(agent => `${count(agent.waiting)} for ${actorName(agent)}`))}` : ''}.`;
    }
    if (many) words += ' Their failures began together, so the cause is something they share, not any one agent.';
    const routes = new Set(group.map(agent => agent.route));
    // Core says when the app is where to look (failing.ask_app_open); an answer from before it said so asks.
    if (routes.size === 1 && routes.has('codex_queue') && group.every(agent => agent.failing.ask_app_open !== false)) {
      words += ` ${many ? 'Their wakes all go' : 'Its wakes go'} through the Codex app's queue, so look there first: is the ChatGPT app open?`;
    }
    problems.push(words);
  }
  for (const agent of agents.filter(agent => agent.not_answering && !agent.failing)) {
    const item = agent.not_answering;
    problems.push(`${actorName(agent)} has not answered its last ${count(item.count)} wakes${Number.isInteger(item.since_ms) ? `, since ${at(item.since_ms, now)}` : ''}; ${plural(agent.waiting, 'message waits', 'messages wait')} for it.`);
  }
  for (const agent of agents) {
    if (externalDeliveryOverdue(agent)) {
      problems.push(`${actorName(agent)} hasn't picked up its messages since ${at(agent.waiting_since_ms, now)}, so its watcher may have stopped.`);
    }
  }
  const machine = answer.machine;
  if (overloaded(machine)) {
    problems.push(`The Mac is overloaded: its load is ${machine.load[0]} on ${machine.cpus} cores, so everything here may be slow.`);
  }
  if (diskBelowFloor(machine)) {
    problems.push(`The Mac has ${freeGB(machine.disk_free_bytes)} GB free, under its ${floorGB(machine.disk_floor_bytes)} GB floor.`);
  }
  if (batteryLow(machine)) {
    const subject = machine.power_source === 'battery' ? 'The Mac is on battery' : 'The Mac battery is';
    problems.push(`${subject} at ${machine.battery_percent}%.`);
  }
  if (answer.passkey_helper && answer.passkey_helper.status !== 'ready') {
    problems.push("The passkey helper isn't working, so no one can sign in or make a passkey from another device.");
  }
  if (typeof answer.release_gap === 'string' && answer.release_gap) problems.push(answer.release_gap);
  if (red.has('refresh_requests')) {
    for (const row of answer.refresh_requests?.items ?? []) {
      const action = row.kind === 'cover_refresh' ? "hasn't refreshed the cover" : "hasn't updated the message";
      problems.push(`${row.agent} ${action} in ${row.topic_title} since ${at(row.requested_ms, now)}.`);
    }
  }
  if (red.has('owner_posts')) {
    for (const row of answer.owner_posts?.items ?? []) {
      problems.push(`${row.agent} hasn't answered ${row.owner_name}'s post in ${row.topic_title} since ${at(row.sent_ms, now)}.`);
    }
  }
  if (typeof answer.queue_build_warning === 'string' && answer.queue_build_warning) problems.push(answer.queue_build_warning);
  if (Array.isArray(answer.queue_review_warnings)) {
    problems.push(...answer.queue_review_warnings.filter(line => typeof line === 'string' && line));
  }
  return problems;
}

export const freeGB = bytes => (Math.floor(bytes / 100_000_000) / 10).toFixed(1);
const floorGB = bytes => Math.ceil(bytes / 100_000_000) / 10;

function diskBelowFloor(machine) {
  return !machine?.sample_stale && Number.isFinite(machine?.disk_free_bytes) &&
    machine.disk_free_bytes < machine.disk_floor_bytes;
}

function batteryLow(machine) {
  return !machine?.sample_stale && Number.isFinite(machine?.battery_percent) && machine.battery_percent < machine.battery_floor_percent;
}

// One agent's line and its details.
function agentLines(agent, now, sending) {
  const waiting = agent.waiting > 0
    ? `${count(agent.waiting)} waiting${Number.isInteger(agent.waiting_since_ms) ? ` since ${at(agent.waiting_since_ms, now)}` : ''}` : 'nothing waiting';
  const state = agent.execution ? ({idle:'idle',working:'working',waiting:'waiting for a reply',stopping:'stopping',stopped:'stopped',failed:'last turn failed',unavailable:'runtime unavailable'}[agent.execution.state] ?? 'state unavailable') : agent.failing ? "can't be woken" : agent.not_answering ? 'not answering' : agent.waking ? 'being woken now'
    : !agent.route ? 'not woken here' : agent.waiting > 0 ? 'wakes going out' : 'all caught up';
  const details = [];
  const refused = agent.ask_refusals;
  if (refused) {
    details.push(`Sends refused: ${plural(refused.question_in_tell, 'question in a Tell', 'questions in Tells')}, ${plural(refused.choices_needed, 'Ask', 'Asks')} without choices or Go ahead.`);
  }
  const replacement = agent.execution?.replacement;
  const age = (now ?? Date.now()) - replacement?.committed_ms;
  const replaced = Number.isInteger(replacement?.committed_ms) && age >= 0 && age < 24 * 60 * 60 * 1000
    && typeof replacement?.old?.thread_id === 'string' && typeof replacement?.new?.thread_id === 'string';
  if (agent.execution) {
    details.push(agent.execution.desired === 'stopped' ? 'Work stays queued. Continue resumes this same agent context.' : 'This agent keeps its Codex context across deliveries and restarts.');
    if (agent.execution.failure && !agent.failing) details.push(`Last failure: ${agent.execution.failure}.`);
    const last = agent.execution.last_finished;
    if (last) details.push(`Last turn ${last.status} at ${at(last.finished_ms, now)}.`);
    if (replaced) {
      details.push(`Context replaced at ${at(replacement.committed_ms, now)}. ${replacement.reason}`);
      details.push(`Previous context: ${replacement.old.thread_id}. Current context: ${replacement.new.thread_id}.`);
      if (Array.isArray(replacement.turns)) details.push(`Triggering turns: ${replacement.turns.join(', ')}.`);
    }
    const recovery = agent.execution.recovery_state;
    if (recovery && recovery !== 'committed') {
      const words = { ready: 'is ready', creating: 'is creating a context', created: 'has a context awaiting setup confirmation',
        prepared: 'is ready to activate', uncertain: 'is unconfirmed', cancelled: 'was cancelled', invalid: 'has an invalid record' };
      details.push(`Context recovery ${words[recovery] ?? 'has an unavailable status'}.`);
    }
  }
  if (agent.failing) details.push(`${failedPhrase(agent.failing, now).replace(/^./, c => c.toUpperCase())} (${plural(agent.failing.count, 'time')}). ${why(agent.failing)}`);
  if (agent.wake_read?.why) details.push(`${agent.wake_read.why}.`);
  // Health's own facts only: what the scheduler then does is its own (docs/effects-runner.md).
  if (agent.not_answering) details.push(`Its last ${count(agent.not_answering.count)} wakes reached it and it has not answered since ${at(agent.not_answering.since_ms, now)}.`);
  if (agent.route) {
    details.push(`Woken through ${ROUTE[agent.route]}.`);
    details.push(Number.isInteger(agent.reached_ms) ? `A wake last got through at ${at(agent.reached_ms, now)}.` : 'No wake has got through yet.');
    // A next wake is said only while a runner sends them.
    if (sending && agent.execution?.desired !== 'stopped' && Number.isInteger(agent.next_due_ms)) details.push(agent.next_due_ms <= now ? 'Its next wake is due now.' : `Its next wake is at ${at(agent.next_due_ms, now)}.`);
    if (!sending && agent.execution?.desired !== 'stopped' && agent.waiting > 0) details.push('It is woken again once the agent runner is back.');
  } else {
    details.push('This Theseus has no route to wake it: it reads its work when it looks.');
  }
  const overdue = externalDeliveryOverdue(agent);
  return { summary: `${actorName(agent)} — ${state} · ${waiting}${overdue ? ' · not picking up messages' : ''}${replaced ? ' · context replaced' : ''}`, details,
    agent: agent.actor_id, roles: agent.roles, execution: agent.execution,
    bad: Boolean(agent.failing || agent.not_answering || overdue) };
}

// Settings can find the standard rows before the first Health read. Conditional
// lines (for example a signal recipient) come from the last rendered answer.
export const healthTitles = Object.freeze({
  runner: 'Agent runner', server: 'Server', 'database-contention': 'Database contention',
  'passkey-helper': 'Passkey helper', machine: 'This Mac', disk: 'Disk',
  power: 'Power', release: 'Latest release', speed: 'Speed', 'action-timing': 'Your tab actions',
});

function slowestCall(phases) {
  const dispatched = new Map();
  let slowest = null;
  for (const phase of phases ?? []) {
    if (!phase.request || phase.clock !== 'browser' || !Number.isFinite(phase.at_ms)) continue;
    if (phase.name === 'fetch_dispatch' && phase.call) {
      dispatched.set(phase.request, phase);
    } else if (phase.name === 'response_headers') {
      const start = dispatched.get(phase.request);
      if (!start || phase.call && start.call !== phase.call) continue;
      const elapsed = phase.duration_ms ?? phase.at_ms - start.at_ms;
      if (elapsed >= 0 && (slowest === null || elapsed > slowest.elapsed)) slowest = { name: start.call, elapsed };
    }
  }
  return slowest;
}

// The page's lines, from one health answer: [{group, key, label, summary, details, bad}].
export function healthLines(answer, { now, feed } = {}) {
  const lines = [];
  const runner = answer.runner;
  const runnerDetails = [];
  if (runner.live && runner.prior) runnerDetails.push(`It came back at ${at(runner.started_ms, now)} ${priorPhrase(runner.prior, now)}.`.replace(' .', '.'));
  if (runner.live && runner.resumed_because === 'cleanup_confirmed') runnerDetails.push('It resumed on its own once it confirmed a stuck broker process was gone.');
  if (!runner.live && runner.prior) runnerDetails.push(`Before that it had come back ${priorPhrase(runner.prior, now)}.`);
  if (runner.live && !runner.prior) runnerDetails.push('Core has no record of how its previous run ended.');
  if (!runner.live) runnerDetails.push('Wakes go out again once a runner takes the role; the supervisor brings it back on its own only after a crash it recorded.');
  lines.push({ group: 'Theseus', key: 'runner', label: healthTitles['runner'], summary: runnerPhrase(runner, now).replace(/^./, c => c.toUpperCase()), details: runnerDetails, bad: (answer.red ?? []).includes('runner') });
  if (typeof answer.queue_audit === 'string' && answer.queue_audit) {
    lines.push({ group: 'Theseus', key: 'queue-audit', label: 'Audit', summary: answer.queue_audit, details: [], bad: false });
  }
  for (const signal of signalRecipients(answer)) {
    const summary = [[signal.queued, 'waiting to send'], [signal.sending, 'sending'], [signal.retrying, 'will try again'],
      [signal.unconfirmed, 'may not have arrived']].filter(([n]) => n).map(([n, words]) => `${count(n)} ${words}`).join(' · ');
    if (!summary) continue;
    const details = [];
    if (signal.retrying) details.push(SIGNAL_RETRY);
    if (signal.unconfirmed) details.push(signalUnconfirmed(signal.name));
    const key = signal.recipient === 'tony' ? 'owner-signal' : `owner-signal:${signal.recipient}`;
    lines.push({ group: 'Theseus', key, label: `Signal to ${signal.name}`,
      summary, details, bad: Boolean(signal.retrying) && (answer.red ?? []).includes('owner_signal') });
  }
  const watcher = answer.mail_watcher;
  if (watcher) {
    let summary = mailWatcherPhrase(watcher, now);
    if (Number.isInteger(watcher.last_email_posted_ms)) {
      summary = `${summary.replace(/\.$/, '')} · Last email posted ${at(watcher.last_email_posted_ms, now)}`;
    }
    lines.push({ group: 'Theseus', key: 'mail-watcher', label: 'Mail watcher', summary, details: [], bad: watcher.red });
  }
  const refreshes = answer.refresh_requests;
  if (refreshes?.items.length) {
    lines.push(waitingLine('refresh-requests', 'Refresh requests', refreshes, row => ({
      topic_id: row.topic_id,
      message_id: row.message_id,
      label: `${row.kind === 'cover_refresh' ? 'Cover refresh' : 'Message update'} in ${row.topic_title}`,
      detail: `Waiting on ${row.agent} since ${at(row.requested_ms, now)}`,
    }), 'More refresh requests are waiting.'));
  }
  const ownerPosts = answer.owner_posts;
  if (ownerPosts?.items.length) {
    lines.push(waitingLine('owner-posts', 'Posts to agents', ownerPosts, row => ({
      topic_id: row.topic_id,
      message_id: row.message_id,
      label: row.post_preview ? `“${row.post_preview}” in ${row.topic_title}` : row.topic_title,
      detail: `Waiting on ${row.agent} since ${at(row.sent_ms, now)}`,
    }), 'More posts to agents are waiting.'));
  }
  const server = answer.server;
  if (server) {
    const live = feedLost(feed) ? 'live updates lost' : server.live_feed ? 'live updates on' : 'no live updates';
    const details = [`It serves database version ${answer.schema_version}.`];
    if (server.people_door === 'not-configured') {
      details.push("Passkey sign-in for other devices isn't set up yet, so Tony's phone reaches Theseus the way it does today (docs/tailnet-access.md).");
    }
    if (!server.read_contention && Number.isInteger(server.database_busy_last_minute)) details.push(`${server.database_busy_last_minute} database-busy replies in the last minute. This count resets when the server restarts.`);
    if (!server.live_feed) details.push('Without live updates, this page and the Health link read again when opened or shown, and a runner that stops answering is told to the team by the next act, not at the moment.');
    lines.push({ group: 'Theseus', key: 'server', label: healthTitles['server'], summary: `Answering since ${at(server.started_ms, now)} · ${live}`, details, bad: feedLost(feed) });
    const waits = server.read_contention;
    if (waits && Number.isInteger(server.database_busy_last_minute)) {
      const busy = server.database_busy_last_minute;
      const writer = answer.longest_database_write;
      const category = Object.hasOwn(WRITE_CATEGORY, writer?.category) && WRITE_CATEGORY[writer.category];
      const measurements = [];
      if (Number.isInteger(waits.longest_wait_ms)) measurements.push(`Longest wait for a read slot ${lockDuration(waits.longest_wait_ms)}.`);
      measurements.push(category && Number.isInteger(writer.hold_ms)
        ? `Longest observed write hold ${lockDuration(writer.hold_ms)} · ${category}.`
        : 'No completed write hold was observed.');
      lines.push({ group: 'Theseus', key: 'database-contention', label: healthTitles['database-contention'],
        summary: waits.lane_refusals || busy
          ? `${readsTurnedAway(waits.lane_refusals)} · ${plural(busy, 'busy reply', 'busy replies')} in the last minute`
          : 'None in the last minute',
        details: measurements, bad: false });
    }
  }
  const helper = answer.passkey_helper;
  if (helper) {
    const ready = helper.status === 'ready';
    const statusWords = { missing: 'Not installed', 'wrong-version': 'Wrong version installed', 'invalid-pin': 'Wrong version installed' };
    lines.push({ group: 'Theseus', key: 'passkey-helper', label: healthTitles['passkey-helper'], bad: !ready,
      summary: ready ? `Ready · webauthn ${helper.version}` : (statusWords[helper.status] ?? 'Not answering'),
      details: ['It checks each passkey sign-in from a phone or another computer.', 'To fix it, follow docs/passkey-helper.md.'] });
  }
  for (const quota of answer.codex_quotas ?? []) {
    const details = quota.windows.map(window =>
      `${quotaWindow(window.minutes)} · ${window.used_percent}% used · Resets at ${datedTime(window.resets_ms)}`);
    if (quota.seats.length > 2) details.unshift(`Seats sharing this quota: ${list(quota.seats)}.`);
    if (Number.isInteger(quota.observed_ms)) details.push(`Last reading at ${datedTime(quota.observed_ms)}.`);
    lines.push({ group: 'Codex quotas', key: `quota:${quota.seats.join(',')}`, label: quotaSeats(quota.seats),
      summary: quotaSummary(quota, now ?? answer.read_ms), details, bad: quotaWarning(quota) });
  }

  for (const agent of answer.agents ?? []) lines.push({ group: 'Agents', key: `agent:${agent.actor_id}`, label: null, title: actorName(agent), ...agentLines(agent, now, runner.live) });
  // The Mac's load and core count are each said, or said to be unreadable; never left out.
  const machine = answer.machine ?? { load: null, cpus: null };
  const cores = machine.cpus ? `${machine.cpus} cores` : 'a core count that could not be read';
  if (machine.load) {
    const [one, five, fifteen] = machine.load, busy = machine.cpus ? one / machine.cpus : null;
    const word = busy === null ? 'how busy is not known' : busy > 1 ? 'overloaded' : busy > 0.7 ? 'busy' : 'light';
    lines.push({ group: 'This Mac and releases', key: 'machine', label: healthTitles['machine'], summary: `Load ${one} on ${cores} · ${word}`,
      details: [`${one} over the last minute, ${five} over 5 minutes, ${fifteen} over 15. Read at ${at(answer.read_ms, now)}, when this page last read Health.`], bad: overloaded(machine) });
  } else {
    lines.push({ group: 'This Mac and releases', key: 'machine', label: healthTitles['machine'], summary: `Its load could not be read · ${cores}`,
      details: [`The Mac did not give its load when this page last read Health, at ${at(answer.read_ms, now)}; it is read again with the next change.`], bad: false });
  }
  const free = Number.isFinite(machine.disk_free_bytes) ? `${freeGB(machine.disk_free_bytes)} GB free` : 'Free space unavailable';
  const floor = Number.isFinite(machine.disk_floor_bytes) ? `${floorGB(machine.disk_floor_bytes)} GB floor` : 'Floor unavailable';
  const drop = machine.disk_drop_gb_per_min > 0 ? ` · dropping ${machine.disk_drop_gb_per_min} GB/min` : '';
  const sampled = Number.isInteger(machine.sample_ms)
    ? [`${machine.sample_stale ? 'Last sampled' : 'Sampled'} at ${at(machine.sample_ms, now)}.`]
    : ['Waiting for a runner sample.'];
  const stale = machine.sample_stale ? ' · stale' : '';
  lines.push({ group: 'This Mac and releases', key: 'disk', label: healthTitles['disk'],
    summary: `${free} · ${floor}${drop}${stale}`, details: sampled, bad: diskBelowFloor(machine),
    diskHistory: machine.disk_history, diskFloor: machine.disk_floor_bytes });
  const source = { ac: machine.charging ? 'Charging' : 'Plugged in', battery: 'On battery' }[machine.power_source] ?? 'Source unavailable';
  const battery = Number.isFinite(machine.battery_percent) ? ` · ${machine.battery_percent}%` : '';
  lines.push({ group: 'This Mac and releases', key: 'power', label: healthTitles['power'],
    summary: `${source}${battery}${stale}`, details: sampled, bad: batteryLow(machine) });
  const release = answer.release;
  if (release) {
    const details = [];
    const check = release.check, train = release.train, scoped = release.scoped;
    const native = check?.native ? `${count(check.native.pass)} of ${count(check.native.total)} browser` : null;
    const parts = check ? [check.python != null && `${count(check.python)} Python`, check.node != null && `${count(check.node)} Node`, native].filter(Boolean) : [];
    if (train) {
      // A release from a merged train (items 481, 482): no release check ran here, so none is said to have passed.
      const first = train.kind === 'judged-first';
      details.push(`It came from a merged train${first ? ' judged before its merge' : ''}, so no release check ran here.`);
      details.push(train.judgment === 'judged'
        ? `${first ? 'That' : 'Its hosted'} judgment: ${count(train.succeeded)} of ${count(train.total)} runs and checks succeeded.`
        : 'Its hosted judgment is still pending.');
    } else if (parts.length) {
      // A small fix deployed on a scoped run (item 608) says which browser steps ran, and its full run: pending, or what it found.
      if (scoped) details.push(`It deployed on a scoped run: ${count(scoped.ran)} of ${count(scoped.steps)} browser steps, the ones its files touch, beside the units, the deploy's refusals and the wake replay.`);
      // Only counts a release check kept are said to have passed; a check with none of them said nothing.
      details.push(`Its release check${Number.isInteger(check.finished_ms) ? ` finished at ${datedTime(check.finished_ms)}` : ''}: ${list(parts)} checks passed.`);
      if (scoped) details.push(scoped.judgment === 'judged' ? `Its full run: ${count(scoped.succeeded)} of ${count(scoped.total)} runs and checks succeeded.` : 'Its full run is still pending.');
    } else {
      details.push('No release check summary was kept for it.');
    }
    if (release.items.length) details.push(`It shipped pipeline ${release.items.length === 1 ? 'item' : 'items'} ${list(release.items.map(String))}.`);
    const age = Number.isInteger(release.minutes_since) ? ` · ${count(release.minutes_since)} min ago` : '';
    lines.push({ group: 'This Mac and releases', key: 'release', label: healthTitles['release'], summary: `Release ${release.release} went live at ${at(release.deployed_ms, now)}${age}`, details, bad: Boolean(answer.release_gap) });
  } else {
    lines.push({ group: 'This Mac and releases', key: 'release', label: healthTitles['release'], summary: 'No release is recorded yet', details: [], bad: false });
  }
  if (answer.speed) {
    const speed = answer.speed;
    lines.push({ group: 'Theseus', key: 'speed', label: healthTitles['speed'], summary: speed.text,
      details: [], measures: speed.measures, bad: speed.alert });
  }
  const timing = answer.tab_performance;
  const ms = value => Number.isFinite(value) ? `${Math.round(value)} ms` : 'unavailable';
  const outcome = row => {
    if (row.outcome === 'failed' && row.failure === 'unknown') return 'unconfirmed';
    const failure = row.failure === 'unknown' ? 'unconfirmed' : row.failure;
    return failure ? `${row.outcome} (${failure})` : row.outcome;
  };
  const timingLine = row => {
    if (row.kind === 'edit_open' || row.kind === 'edit_save') {
      const phase = name => row.phases.find(p => p.name === name && p.clock === 'browser');
      const opening = row.kind === 'edit_open';
      const end = opening ? phase('edit_focused') : phase('edit_card_dom') ?? phase('edit_reader_dom');
      const shown = !opening && phase('edit_shown');
      const confirmed = phase('edit_confirmed'), read = phase('edit_read');
      const gap = read && confirmed && read.at_ms >= confirmed.at_ms ? read.at_ms - confirmed.at_ms : null;
      const drawn = read && end && read.duration_ms != null ? end.at_ms - read.at_ms - read.duration_ms : null;
      const label = opening ? 'Edit to focus' : end?.name === 'edit_reader_dom' ? 'Save to Reader' : 'Done to card';
      const completion = ms(row.outcome === 'complete' ? end?.at_ms : null);
      const confirmation = confirmed ? 'confirmed at ' + ms(confirmed.at_ms) : 'confirmation unavailable';
      const details = shown
        ? ['Done to words ' + ms(shown.at_ms), confirmation, end && row.outcome === 'complete'
          ? (end.name === 'edit_reader_dom' ? 'Reader' : 'card') + ' updated at ' + completion : 'redraw time unavailable']
        : [label + ' ' + completion];
      details.push(outcome(row), 'loaded build ' + row.build);
      if (!opening) {
        if (phase('edit_draft_wait')) details.push('draft wait ' + ms(phase('edit_draft_wait').duration_ms));
        if (!shown) details.push(confirmation);
        const closed = phase('edit_closed');
        details.push(closed ? 'editor closed at ' + ms(closed.at_ms) : 'editor close unavailable',
          'until read ' + ms(gap), 'read ' + ms(read?.duration_ms), 'redraw ' + ms(drawn >= 0 ? drawn : null));
      }
      const prior = phase('edit_prior_draft');
      if (prior) {
        const duration = name => ms(row.phases.find(p => p.name === name && p.request === prior.request)?.duration_ms);
        details.push('draft already in flight, admission ' + duration('server_admission') + ', store ' +
          duration('server_store') + ', to headers ' + duration('response_headers'));
      }
      for (const request of row.phases.filter(p => p.name === 'fetch_dispatch' && p.call && p.request)) {
        const match = name => row.phases.find(p => p.request === request.request && p.name === name);
        const headers = match('response_headers'), decoded = match('response_decoded');
        details.push(request.call + ' dispatched at ' + ms(request.at_ms) +
          ', admission ' + ms(match('server_admission')?.duration_ms) + ', store ' + ms(match('server_store')?.duration_ms) +
          ', headers at ' + ms(headers?.at_ms) + ', decoded at ' + ms(decoded?.at_ms));
      }
      if (row.dropped_phases) details.push(row.dropped_phases + ' phases omitted');
      return details.join(' · ');
    }
    const call = slowestCall(row.phases);
    const callDetail = call ? ` · slowest call ${call.name} ${ms(call.elapsed)}` : '';
    return `${row.kind}: ${ms(row.elapsed_ms)} · ${outcome(row)}${callDetail} · loaded build ${row.build} · ${row.burden.loaded_messages} loaded messages, ${row.burden.rendered_cards} cards; recorder ${ms(row.overhead_ms)}; ${row.dropped_phases} phases omitted.`;
  };
  const latestSends = timing?.latest_sends ?? [];
  const latestEdits = timing?.latest_edits ?? [];
  const details = timing ? [
    `Recorded window: ${timing.window_start_ms === null ? 'no observations' : datedTime(timing.window_start_ms)} to ${datedTime(timing.window_end_ms)}. Cap ${timing.record_limit}; retained for ${timing.retention_ms / 60000} minutes after receipt.`,
    `${timing.counts.complete} complete, ${timing.counts.failed} failed, ${timing.counts.incomplete} incomplete and ${timing.counts.running} still running.`,
    `${timing.cap_dropped} cap drops; ${timing.expired} expired; at least ${timing.local_lost} local drops and ${timing.report_failures} report failures observed. A tab lost before upload is unknown.`,
    ...timing.slowest.map(timingLine),
    ...(latestSends.length ? ['Latest completed send per loaded build:', ...latestSends.map(timingLine)] : []),
    ...(latestEdits.length ? ['Latest completed edits per loaded build', ...latestEdits.map(timingLine)] : []),
    ...timing.unfinished.map(row => `Unfinished ${row.kind}: ${outcome(row)}; last observed ${ms(row.elapsed_ms)}.`),
    'Browser and server durations use separate clocks. Frame callbacks do not prove pixels; long tasks and idle gaps do not measure renderer CPU.'
  ] : ['No timing observations are available.'];
  lines.push({ group: 'Theseus', key: 'action-timing', label: healthTitles['action-timing'], summary: timing ? `${timing.retained} recorded observations` : 'Unavailable', details, bad: false });
  return lines;
}

export class HealthPage {
  constructor({ host, read, control = null, feed = () => null, now = () => Date.now(), current = () => true, doc = host.ownerDocument }) {
    Object.assign(this, { host, read, control, feed, now, current, doc });
    this.controlling = new Set(); this.controlError = null;
    this.answer = null; this.open = new Set(); this.failed = false;
    this.refresh = () => this.load();
    // The commit the answer is true at, and the commit the live feed named when it last came back (health-light.mjs).
    this.seq = -1; this.known = -1; this.floor = -1;
  }

  // A live feed event: the number it came back with, or a commit.
  heard(event) {
    if (Number.isSafeInteger(event?.seq)) {
      this.known = Math.max(this.known, event.seq);
      if (event.kind === 'state' && event.state === 'live') this.floor = event.seq;
    }
    if (event?.kind === 'state') this.paint();
  }

  async load() {
    clearTimeout(this.refreshTimer);
    if (!this.current()) return false;
    const started = this.known;
    try {
      const answer = await this.read();
      if (!readable(answer)) throw new Error('Health could not be read: the answer did not say what is red.');
      this.answer = answer;
      // A server that does not name the commit: the commit known when the read began.
      this.seq = Number.isSafeInteger(answer.commit_seq) ? answer.commit_seq : started;
      this.failed = false;
    } catch (error) {
      this.failed = error?.message || 'Health could not be read.';
    }
    if (!this.current()) return false;
    const { contention_refresh_in_ms: contention, passkey_refresh_in_ms: passkey } = this.answer?.server ?? {};
    const machine = this.answer?.machine?.refresh_in_ms;
    const mail = this.answer?.mail_watcher?.refresh_in_ms;
    const passkeyDelay = Number.isInteger(passkey) && passkey > 0 && passkey <= 301000 ? passkey : Infinity;
    const delay = this.failed && Number.isFinite(passkeyDelay) ? 5000 : Math.min(
      Number.isInteger(contention) && contention > 0 && contention <= 60000 ? contention : Infinity,
      passkeyDelay,
      Number.isInteger(machine) && machine > 0 && machine <= 60000 ? machine : Infinity,
      Number.isInteger(mail) && mail > 0 && mail <= 30000 ? mail : Infinity,
    );
    clearTimeout(this.refreshTimer);
    if (Number.isFinite(delay)) {
      this.refreshTimer = setTimeout(() => {
        if (this.current() && this.doc.visibilityState !== 'hidden') void this.refresh();
      }, delay);
    }
    this.paint();
    return !this.failed;
  }

  el(tag, text, className) {
    const node = this.doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  paint() {
    // Lines opened stay open across reads.
    for (const details of this.host.querySelectorAll('details[data-key]')) {
      if (details.open) this.open.add(details.dataset.key); else this.open.delete(details.dataset.key);
    }
    const parts = [];
    if (this.controlError) parts.push(this.el('p', this.controlError, 'notice'));
    if (this.failed) parts.push(this.el('p', this.answer ? `${this.failed} What is shown is from the last read.` : this.failed, 'notice'));
    if (!this.answer) { this.host.replaceChildren(...parts); return; }
    const now = this.now(), feed = this.feed();
    const problems = healthProblems(this.answer, { now, feed, behind: this.seq < this.floor });
    const top = this.el('section', undefined, problems.length ? 'health-top health-bad' : 'health-top');
    top.setAttribute('aria-label', 'What needs attention');
    top.setAttribute('role', 'status');
    if (problems.length) for (const words of problems) top.append(this.el('p', words));
    else top.append(this.el('p', 'Everything is working: the agent runner is sending wakes and they are getting through.'));
    const refused = this.answer.server?.read_contention?.lane_refusals;
    if (refused > 0) top.append(this.el('p', `The database was briefly busy: ${readsTurnedAway(refused)}.`));
    parts.push(top);
    let group = null;
    const lines = this.el('div', undefined, 'health-lines');
    for (const line of healthLines(this.answer, { now, feed })) {
      if (line.group !== group) { group = line.group; lines.append(this.el('h2', group, 'health-heading')); }
      const details = this.el('details', undefined, line.bad ? 'health-line bad' : 'health-line');
      details.dataset.key = line.key;
      details.dataset.rowTitle = line.label ?? line.title;
      details.open = this.open.has(line.key);
      const summary = this.el('summary');
      if (line.label) summary.append(this.el('span', `${line.label}: `, 'health-label'));
      summary.append(this.el('span', line.summary));
      if (line.diskHistory?.length > 1) summary.append(this.diskTrend(line.diskHistory, line.diskFloor));
      if (line.roles?.length) summary.append(' ', roleChips(this.doc, line.roles));
      details.append(summary);
      if (this.control && line.execution?.can_control) {
        const desired = line.execution.desired === 'stopped' ? 'running' : 'stopped';
        const button = this.el('button', desired === 'running' ? 'Continue' : 'Stop');
        button.dataset.agentControl = line.agent;
        button.disabled = this.controlling.has(line.agent);
        button.onclick = async () => {
          if (this.controlling.has(line.agent)) return;
          this.controlling.add(line.agent); this.controlError = null; button.disabled = true;
          try {
            const receipt = await this.control(line.agent, desired, line.execution.execution_revision);
            if (receipt?.status !== 'committed') throw new Error(receipt?.error?.message ?? 'The change could not be confirmed. Read the current state and try again.');
          } catch (error) { this.controlError = error?.message ?? 'The change could not be confirmed.'; }
          finally { this.controlling.delete(line.agent); await this.load(); }
        };
        details.append(button);
      }
      if (line.execution?.work) {
        const work=line.execution.work, link=this.el('a',line.execution.state==='waiting'?'Open the question':'Open queued work');
        link.href='/?'+new URLSearchParams({topic:work.topic_id,message:work.message_id});
        const row=this.el('p');row.append(link);details.append(row);
      }
      for (const item of line.links ?? []) {
        const link = this.el('a', item.label);
        link.href = '/?' + new URLSearchParams({ topic: item.topic_id, message: item.message_id });
        const row = this.el('p');
        row.append(link);
        if (item.detail) row.append(' · ' + item.detail);
        details.append(row);
      }
      for (const words of line.details) details.append(this.el('p', words, 'muted'));
      for (const measure of line.measures ?? []) {
        details.append(this.el('p', measure.text, measure.alert ? 'health-metric-alert' : undefined));
      }
      lines.append(details);
    }
    parts.push(lines);
    this.host.replaceChildren(...parts);
  }

  diskTrend(history, floor) {
    const canvas = this.el('canvas', undefined, 'health-disk-trend');
    canvas.width = 216;
    canvas.height = 48;
    const [start, first] = history[0], [end, last] = history[history.length - 1];
    const values = history.map(([, bytes]) => bytes);
    const hasFloor = Number.isFinite(floor);
    if (hasFloor) values.push(floor);
    const low = Math.min(...values), span = Math.max(1, Math.max(...values) - low);
    const label = `Free disk space over ${plural(Math.max(1, Math.round((end - start) / 60_000)), 'minute', 'minutes')}: ${freeGB(first)} to ${freeGB(last)} GB${hasFloor ? `, ${floorGB(floor)} GB floor` : ''}`;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', label);
    const context = canvas.getContext('2d');
    if (context) {
      const style = this.doc.defaultView.getComputedStyle(this.doc.documentElement);
      const yAt = bytes => span === 1 ? canvas.height / 2 : canvas.height - 2 - (canvas.height - 4) * (bytes - low) / span;
      if (hasFloor) {
        context.save();
        context.strokeStyle = style.getPropertyValue('--muted').trim() || '#647686';
        context.globalAlpha = 0.65;
        context.lineWidth = 1.5;
        context.setLineDash([5, 5]);
        context.beginPath();
        context.moveTo(2, yAt(floor));
        context.lineTo(canvas.width - 2, yAt(floor));
        context.stroke();
        context.restore();
      }
      context.strokeStyle = style.getPropertyValue('--chart-1').trim() || '#2f6db0';
      context.fillStyle = context.strokeStyle;
      context.lineWidth = 3;
      context.beginPath();
      let previous = -Infinity;
      for (const [at, bytes] of history) {
        const x = 2 + (canvas.width - 4) * (at - start) / (end - start);
        const y = yAt(bytes);
        if (at - previous > 180_000) context.moveTo(x, y);
        else context.lineTo(x, y);
        context.fillRect(x - 1, y - 1, 2, 2);
        previous = at;
      }
      context.stroke();
    }
    return canvas;
  }
}

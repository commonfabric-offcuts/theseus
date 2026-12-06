import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixtureControl } from '../tests/fixture_control.mjs';
import { instrument, samplePage } from './release_speed_probe.mjs';

const fixtureScript = fileURLToPath(new URL('./agent_cards_speed_fixture.py', import.meta.url));

function plan(quick) {
  const minuteMs = quick ? 15000 : 60000;
  const counts = quick ? [4, 4, 6] : [24, 24, 55];
  return counts.map((count, index) => ({
    name: ['steady-1', 'steady-2', 'burst'][index], count,
    start_ms: minuteMs * index, end_ms: minuteMs * (index + 1),
  }));
}

async function at(start, offset, signal) {
  signal.throwIfAborted();
  const deadline = start + offset;
  let remaining = deadline - performance.now();
  while (remaining > 0) {
    await sleep(Math.ceil(remaining), undefined, { signal });
    remaining = deadline - performance.now();
  }
}

async function traffic(control, phases, postCount, start, signal) {
  const total = phases.reduce((sum, phase) => sum + phase.count, 0);
  let serial = 0;
  const records = [];
  for (const phase of phases) {
    const interval = (phase.end_ms - phase.start_ms) / phase.count;
    for (let index = 0; index < phase.count; index++) {
      // Offer one write per slot. Brief backpressure can move a receipt
      // past the next scheduled offer, but every commit must stay in its minute.
      const due = phase.start_ms + index * interval;
      await at(start, due, signal);
      const started_ms = performance.now() - start;
      assert.ok(started_ms - due < interval,
        `Traffic offer ${serial + 1} started ${Math.round(started_ms - due)} ms late in ${phase.name}`);
      const post = Math.floor((serial + 1) * postCount / total) > Math.floor(serial * postCount / total);
      serial++;
      const receipt = await control({ method: 'commit', post });
      const finished_ms = performance.now() - start;
      assert.ok(finished_ms <= phase.end_ms,
        `Traffic commit ${serial} finished ${Math.round(finished_ms - phase.end_ms)} ms after ${phase.name}`);
      records.push({ phase: phase.name, due_ms: due, started_ms, finished_ms, ...receipt });
    }
  }
  return records;
}

function teamTrace(page) {
  const reads = [], commits = new Map();
  const requested = new Map();
  page.on('request', request => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/view') return;
    const { name } = request.postDataJSON();
    const read = { name, at: performance.now() };
    requested.set(request, read);
    reads.push(read);
  });
  page.on('response', response => {
    const read = requested.get(response.request());
    if (!read) return;
    requested.delete(response.request());
    read.status = response.status();
    const header = response.headers()['server-timing'] ?? '';
    const ms = header.match(/(?:^|,\s*)aim_store;dur=([\d.]+)/);
    if (ms) read.store_ms = Number(ms[1]);
  });
  page.on('websocket', socket => {
    if (new URL(socket.url()).pathname !== '/api/live') return;
    socket.on('framereceived', ({ payload }) => {
      try {
        const { seq } = JSON.parse(payload.toString());
        if (Number.isSafeInteger(seq) && !commits.has(seq)) commits.set(seq, performance.now());
      } catch { /* The page handles protocol errors. */ }
    });
  });
  return { reads, commits };
}

async function verifyTeam(team, ids) {
  assert.equal(await team.evaluate(() => document.visibilityState), 'visible', 'Team must remain visible');
  for (const id of ids) await team.locator('.team-grid [data-team-actor="' + id + '"]').waitFor();
}

async function samplePhases(page, team, server, ids, phases, start, signal) {
  const samples = [];
  for (const phase of phases) {
    const interval = (phase.end_ms - phase.start_ms) / phase.count;
    const during = phase.start_ms + Math.max(1, Math.floor(phase.count / 6)) * interval;
    await at(start, during - 100, signal);
    const started_ms = performance.now() - start;
    await page.evaluate(() => sessionStorage.removeItem('release-speed-delay-editor'));
    const ordinary = await samplePage(page, server, false, { keyboardJump: true });
    await page.evaluate(() => sessionStorage.setItem('release-speed-delay-editor', '1'));
    const delayed = await samplePage(page, server, true, { keyboardJump: true });
    const finished_ms = performance.now() - start;
    await verifyTeam(team, ids);
    assert.equal(await page.evaluate(() => document.visibilityState), 'visible', 'The topic must remain visible');
    assert.ok(finished_ms < phase.end_ms, 'Topic probes overran ' + phase.name);
    samples.push({ phase: phase.name, started_ms, finished_ms, ...ordinary, delayed });
  }
  return samples;
}

async function side(browser, checkout, recipe, root, quick) {
  const child = spawn('/usr/bin/python3', ['-IB', fixtureScript, checkout, recipe, root]);
  child.stderr.pipe(process.stderr, { end: false });
  const { control, exit } = fixtureControl(child);
  let teamContext, topicContext;
  try {
    const server = await control({ method: 'ready' });
    const { origin, actor, instance, ...fixture } = server;
    // Two contexts give Chrome two visible pages during the keyboard probes.
    const options = { viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' };
    teamContext = await browser.newContext(options);
    topicContext = await browser.newContext(options);
    await topicContext.addInitScript(instrument, { instance, actor });
    const team = await teamContext.newPage();
    const topic = await topicContext.newPage();
    team.setDefaultTimeout(15000);
    topic.setDefaultTimeout(15000);
    const trace = teamTrace(team);
    await team.goto(origin + '/?team=w');
    await team.getByRole('heading', { name: 'Team', exact: true }).waitFor();
    const ids = Object.keys(fixture.agent_activity);
    assert.equal(ids.length, 8);
    await verifyTeam(team, ids);
    await team.evaluate(() => {
      window.teamHiddenDuringRun = false;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') window.teamHiddenDuringRun = true;
      });
    });
    await topic.goto(origin + '/?topic=' + server.target_topic);
    await topic.locator('body[data-ready=true]').waitFor();
    assert.equal(await team.evaluate(() => document.visibilityState), 'visible', 'Team started hidden');
    assert.equal(await topic.evaluate(() => document.visibilityState), 'visible', 'The topic started hidden');

    const phases = plan(quick);
    const abort = new AbortController();
    await control({ method: 'begin' });
    const start = performance.now();
    const last = phases.at(-1).end_ms;
    const active = [traffic(control, phases, quick ? 7 : 50, start, abort.signal),
      samplePhases(topic, team, server, ids, phases, start, abort.signal), at(start, last, abort.signal)];
    let commits, samples;
    try {
      [commits, samples] = await Promise.all(active);
    } finally {
      abort.abort();
      await Promise.allSettled(active);
    }
    const teamCommits = [...trace.commits.values()].filter(at => at >= start && at < start + last);
    assert.ok(teamCommits.length > 1, 'Team received no live commits during the comparison');
    await verifyTeam(team, ids);
    assert.equal(await team.evaluate(() => window.teamHiddenDuringRun), false, 'Team became hidden during traffic');
    const contention = await control({ method: 'finish' });
    const reads = trace.reads
      .map(({ at, ...read }) => ({ ...read, at_ms: at - start }))
      .filter(read => read.at_ms >= 0 && read.at_ms < last);
    for (const phase of phases) {
      assert.ok(reads.some(read => read.at_ms >= phase.start_ms && read.at_ms < phase.end_ms && read.status === 200),
        'Team made no successful view request in ' + phase.name);
    }
    return { fixture, phases, commits, samples, reads, contention, team_live_commits: teamCommits.length };
  } finally {
    try {
      await Promise.allSettled([topicContext?.close(), teamContext?.close()]);
    } finally {
      child.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null });
    }
  }
}

const [chrome, playwright, recipe, scratch, out, quickFlag] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(join(playwright, 'index.mjs')));
const quick = quickFlag === '--quick';
const browser = await chromium.launch({ executablePath: chrome });
const report = { chrome: browser.version(), quick };
try {
  for (const name of ['base', 'candidate']) {
    report[name] = await side(browser, join(scratch, name), recipe, join(scratch, name + '-seed'), quick);
    await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  }
} finally {
  await browser.close();
}

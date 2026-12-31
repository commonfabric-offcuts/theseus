// External test runner only. Both pages come from one clean checkout.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {fstatSync, readdirSync, statSync} from 'node:fs';
import {appendFile, mkdtemp, readFile, realpath, writeFile} from 'node:fs/promises';
import {cpus, getPriority, hostname, loadavg, userInfo} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {busyPercent, quietSettings, waitForQuiet} from './clew_quiet.mjs';
import {parseArgs} from 'node:util';
import {runCase} from './clew_case.mjs';
import {chromium, safari} from './clew_drivers.mjs';
import {composerStop, metrics, order, score, topics} from './clew_score.mjs';

process.umask(0o077);
const {values} = parseArgs({options: {
  mode: {type:'string', default:'smoke'}, engine: {type:'string', default:'chromium'},
  scratch: {type:'string'}, shapes: {type:'string'}, checkout: {type:'string'},
  baseline: {type:'string'}, topic: {type:'string'}, 'sample-only': {type:'boolean'},
  selectors: {type:'string'}, 'max-busy-percent': {type:'string'}, 'wait-seconds': {type:'string'},
}});
const {mode, engine} = values;
const timed = ['dry','compare'].includes(mode);
assert(['dry','compare','smoke','stress'].includes(mode) && ['chromium','safari'].includes(engine));
assert(values.scratch && values.shapes, 'Pass --scratch and --shapes');
assert(mode === 'smoke' || !(values.topic || values['sample-only']), 'Only smoke accepts a subset');
assert(!values.topic || topics.includes(values.topic));
if (mode === 'stress') { assert.equal(engine,'chromium'); values.topic = 'harbor'; }
assert.equal(!!values.baseline, mode === 'compare', 'Compare needs --baseline dry-run/cases.ndjson');
const dir = import.meta.dirname;
const source = await realpath(values.checkout || join(dir,'..'));
const git = (...args) => execFileSync('git', ['-C', source, ...args], {encoding:'utf8'}).trim();
const checkout = git('rev-parse', 'HEAD');
const clean = () => {
  assert.equal(git('rev-parse', 'HEAD'), checkout);
  assert.equal(git('status', '--porcelain', '--untracked-files=all', '--', 'web', 'aim_next', 'clew'), '', 'Page or Core differs from commit');
};
clean();
const quiet = quietSettings(values['max-busy-percent'], values['wait-seconds']);
const running = statSync(join(process.env.THESEUS_LOCK_DIR || join(userInfo().homedir, '.local/share/theseus/locks'), 'landing-running'));
const inherited = readdirSync('/dev/fd').some(fd => {
  try {
    const s = fstatSync(Number(fd));
    return s.dev === running.dev && s.ino === running.ino;
  } catch { return false; }
});
assert(inherited && getPriority() >= 15 && process.env.THESEUS_LANE_SEAT, 'Use lane_lock.py run --background with THESEUS_LANE_SEAT');
const selectors = {path:'/clew/', ...(values.selectors && JSON.parse(await readFile(values.selectors, 'utf8')))};
const baseline = values.baseline ? score((await readFile(values.baseline, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))) : null;
if (baseline) {
  assert.equal(baseline.verdict, 'calibration', 'Resolve the held calibration before comparing');
  assert.deepEqual(baseline.quiet, quiet, 'Calibration quiet settings differ');
}
const digest = createHash('sha256');
for (const name of ['fixture.py','shapes.py','probe.mjs','drivers.mjs','case.mjs','quiet.mjs','score.mjs','pairs.mjs']) {
  digest.update(await readFile(join(dir, 'clew_' + name)));
}
const harness = digest.digest('hex');
if (baseline) {
  assert.equal(baseline.identity.harness, harness, 'Calibration uses a different runner');
  assert.equal(baseline.identity.engine, engine, 'Calibration uses a different engine');
}
const out = await mkdtemp(join(await realpath(values.scratch), mode + '-' + engine + '-'));
console.log(out);
const admission = {quiet};
try {
  await waitForQuiet(quiet, admission);
} catch (error) {
  admission.error = error.message;
  throw error;
} finally {
  await writeFile(join(out,'admission.json'), JSON.stringify(admission) + '\n');
}
const flags = ['-IB', join(dir,'clew_fixture.py'), '--checkout', source, '--scratch', out,
  '--shapes', await realpath(values.shapes), '--paired'];
if (values['sample-only']) flags.push('--sample-only');
const child = spawn('/usr/bin/python3', flags, {stdio:['pipe','pipe','inherit']});
const exited = once(child,'exit');
const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
const send = async key => {
  if (key) child.stdin.write(key + '\n');
  const {value, done} = await lines.next();
  assert(!done, 'Fixture stopped unexpectedly');
  return JSON.parse(value);
};
// Compare hosts without including the computer's name in results.
const machine = createHash('sha256').update(hostname()).digest('hex');
const rows = [];
async function measure(topic, pair, arm) {
  const side = mode === 'compare' && arm === 'B' ? 'clew' : 'today';
  const info = await send(rows.length ? 'fresh' : undefined);
  const {builds, shape, topics} = info;
  if (baseline) assert.equal(builds.today, baseline.builds.today, 'Calibration uses a different current page');
  const build = builds[side];
  assert(build && (side === 'today' || build !== builds.today), 'Expected a separate stamp for each page');
  const row = {mode, engine, machine, checkout, harness, shape, build, builds, topics, topic, pair, arm, side, nice:getPriority()};
  row.quiet = quiet;
  if (!rows.length && admission.discardedMs) row.admission = admission;
  row.preflight = {};
  let browser, start;
  try {
    // The browser's own CPU work belongs in the case, outside the gate.
    start = await waitForQuiet(quiet, row.preflight);
    row.before = loadavg()[0];
    browser = await (engine === 'safari' ? safari : chromium)();
    row.version = browser.version;
    await runCase(browser, info, topic, side, send, row, side === 'clew' ? selectors : {});
    row.busyPercent = busyPercent(start, cpus());
    row.after = loadavg()[0];
    row.summary = metrics(row, timed);
  } catch (error) {
    row.error = error.message;
    if (start && row.busyPercent == null) {
      try { row.busyPercent = busyPercent(start, cpus()); }
      catch (sample) { row.cpuError = sample.message; }
    }
    throw error;
  } finally {
    row.after ??= loadavg()[0];
    try { await browser?.close(); }
    finally { await appendFile(join(out,'cases.ndjson'), JSON.stringify(row) + '\n'); }
  }
  console.log(topic, pair, arm, side, row.preflight.busyPercent, row.busyPercent, row.before, row.after, row.summary.opening);
  rows.push(row);
}
let stopped;
try {
  run: for (const topic of values.topic ? [values.topic] : topics) {
    for (let pair = 1; pair <= (timed ? 15 : 1); pair++) {
      for (const arm of timed ? order(pair) : ['A']) {
        await measure(topic, pair, arm);
        if (rows.at(-1).pageFailure && (stopped = composerStop(rows))) break run;
      }
    }
  }
} finally {
  child.stdin.end();
  const [code] = await exited;
  if (code) process.exitCode = 1;
}
clean();
assert(!process.exitCode, 'Fixture failed to close');
const report = timed ? stopped ?? score(rows, baseline) : {verdict:mode + ' only', cases:rows.length, quiet};
await writeFile(join(out,'report.json'), JSON.stringify(report,null,2) + '\n');
if (timed) {
  const {A, B} = report.pageFailureCounts;
  console.log('Composer failures:', 'A (today)', A, 'of', report.casesByArm.A,
    mode === 'compare' ? 'B (Clew)' : 'B (today)', B, 'of', report.casesByArm.B);
  if (stopped) console.log('Stopped after', report.cases, 'cases.', ...report.held);
}
console.log(report.verdict);
if (['fail', 'held'].includes(report.verdict)) process.exitCode = 1;

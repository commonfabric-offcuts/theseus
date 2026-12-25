// The Health page's words and the Health link (item 109, docs/health.md): what
// is red is Core's one rule (answer.red), each red thing says why in Core's
// words, and the link lights while anything is red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HealthPage, healthLines, healthProblems } from '../web/health.mjs';
import { CHECKING_WORDS, HealthLight, LIT_WORDS, UNREAD_WORDS, standing } from '../web/health-light.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { waitingFavicon } from '../web/waiting-favicon.mjs';

const NOW = new Date(2026, 10, 7, 9, 0).getTime();
const MIN = 60 * 1000;
const runner = (state, extra = {}) => ({ live: state === 'running', state, since_ms: NOW - 30 * MIN, ...extra });
const agent = (id, extra = {}) => ({ actor_id: id, name: id, route: 'codex_queue', waiting: 0, waiting_since_ms: null, next_due_ms: null, reached_ms: NOW - 90 * MIN, ...extra });
const failing = (reason, why, extra = {}) => ({ count: 5, since_ms: NOW - 60 * MIN, outcome: 'error', reason, why, ...extra });
const answer = (extra = {}) => ({ red: [], runner: runner('running', { started_ms: NOW - 120 * MIN }), agents: [], machine: { load: [1, 1, 1], cpus: 8 }, release: null, read_ms: NOW, ...extra });

test('Health highlights overdue external delivery and clears it after acknowledgement', async () => {
  const doc = miniDocument();
  const host = doc.createElement('div');
  const overdue = agent('outside', { route: null, waiting: 2, waiting_since_ms: NOW - 16 * MIN,
    external_delivery_overdue: true });
  let report = answer({ agents: [overdue] });
  const page = new HealthPage({ host, doc, read: async () => report, now: () => NOW });
  await page.load();
  assert.deepEqual(healthProblems(report, { now: NOW }), [
    "outside hasn't picked up its messages since 8:44 AM, so its watcher may have stopped.",
  ]);
  assert.equal(healthLines(report, { now: NOW }).find(row => row.key === 'agent:outside').bad, true);
  assert.match(host.text, /watcher may have stopped/);
  assert.match(host.querySelector('[data-key="agent:outside"]').text, /not picking up messages/);

  report = answer({ agents: [agent('outside', { route: null })] });
  await page.load();
  assert.doesNotMatch(host.text, /watcher may have stopped|not picking up messages/);
  assert.equal(healthLines(report, { now: NOW }).find(row => row.key === 'agent:outside').bad, false);
});

test('Health ignores an overdue flag without a valid waiting timestamp', () => {
  const report = answer({ agents: [agent('outside', { route: null, waiting: 2, external_delivery_overdue: true })] });
  assert.deepEqual(healthProblems(report, { now: NOW }), []);
  const row = healthLines(report, { now: NOW }).find(item => item.key === 'agent:outside');
  assert.equal(row.bad, false);
  assert.doesNotMatch(row.summary, /not picking up messages/);
});

test('Health opens the refusal counts in the affected agent’s row', async () => {
  const doc = miniDocument();
  const host = doc.createElement('div');
  const report = answer({ agents: [
    agent('builder', { ask_refusals: { question_in_tell: 1, choices_needed: 2 } }),
    agent('reviewer'),
  ] });
  const page = new HealthPage({ host, doc, read: async () => report, now: () => NOW });
  await page.load();
  const expected = 'Sends refused: 1 question in a Tell, 2 Asks without choices or Go ahead.';
  assert.ok(host.querySelector('[data-key="agent:builder"]').text.includes(expected));
  assert.doesNotMatch(host.querySelector('[data-key="agent:reviewer"]').text, /Sends refused/);
  assert.deepEqual(healthProblems(report, { now: NOW }), []);
});

test('Health links to current refresh work and clears it on the next read', async () => {
  const doc = miniDocument();
  const host = doc.createElement('div');
  const item = { kind: 'cover_refresh', topic_id: 't1', message_id: 'root', topic_title: 'Release queue',
    requested_ms: NOW - 10 * MIN, agent: 'Builder' };
  const post = { topic_id: 't1', message_id: 'post', topic_title: 'Release queue', sent_ms: NOW - 5 * MIN,
    agent: 'Builder', owner_name: 'Tony', post_preview: 'Can you check the…' };
  let report = answer({ red: ['owner_posts', 'refresh_requests'],
    refresh_requests: { items: [item], more: false }, owner_posts: { items: [post], more: false } });
  const page = new HealthPage({ host, doc, read: async () => report, now: () => NOW });
  await page.load();
  const line = host.querySelector('[data-key=refresh-requests]');
  assert.match(line.querySelector('summary').text, /Refresh requests: 1 waiting on agents/);
  assert.equal(line.querySelector('a').text, 'Cover refresh in Release queue');
  assert.equal(line.querySelector('a').href, '/?topic=t1&message=root');
  const posted = host.querySelector('[data-key=owner-posts]');
  assert.match(posted.querySelector('summary').text, /Posts to agents: 1 waiting on agents/);
  assert.equal(posted.querySelector('a').text, '“Can you check the…” in Release queue');
  assert.equal(posted.querySelector('a').href, '/?topic=t1&message=post');
  assert.deepEqual(healthProblems(report, { now: NOW }), [
    "Builder hasn't refreshed the cover in Release queue since 8:50 AM.",
    "Builder hasn't answered Tony's post in Release queue since 8:55 AM.",
  ]);
  report = answer();
  await page.load();
  assert.equal(host.querySelector('[data-key=refresh-requests]'), null);
  assert.equal(host.querySelector('[data-key=owner-posts]'), null);
});

test('Health shows the affected connector and how the next host restart picks up sign-in', () => {
  const red = ['connector_sign_in'];
  const ownerText = "hosted-a can't use drive or mail until you sign in again. " +
    'Ask tony-hands for the sign-in links. They work after the next restart.';
  const generalText = 'An agent needs its owner to sign in to a connection again. Its owner can see which one here.';
  const owner = answer({ red, connector_sign_in: [ownerText] });
  const observer = answer({ red, connector_sign_in: [generalText] });
  assert.deepEqual(healthProblems(owner, { now: NOW }), [ownerText]);
  assert.deepEqual(healthProblems(observer, { now: NOW }), [generalText]);
  assert.deepEqual(healthProblems(answer(), { now: NOW }), []);
});

test('Health shows the Build-role warning when Core keeps the previous queue target', () => {
  const warning = 'Queue wakes have no eligible Build agent. The queue still uses build-master.';
  assert.deepEqual(healthProblems(answer({ queue_build_warning: warning }), { now: NOW }), [warning]);
  assert.deepEqual(healthProblems(answer(), { now: NOW }), []);
});

test('Codex quotas warn about approaching exhaustion and say when there are no recent readings', () => {
  const quotas = [
    { seats: ['build-a', 'build-b', 'coder', 'designer'], status: 'warning', observed_ms: NOW,
      runs_out_ms: NOW + 120 * MIN, windows: [
        { minutes: 10080, used_percent: 81, resets_ms: NOW + 2000 * MIN },
      ] },
    { seats: ['reviewer'], status: 'reached', observed_ms: NOW, runs_out_ms: null, resumes_ms: NOW + 360 * MIN, windows: [] },
    { seats: ['design'], status: 'unavailable', observed_ms: null, runs_out_ms: null, windows: [] },
  ];
  const current = answer({ codex_quotas: quotas });
  const warnings = healthProblems(current, { now: NOW });
  assert.match(warnings[0], /^Codex quota for build-a, build-b \+2 runs out around 11:00 AM/);
  assert.match(warnings[1], /^Codex quota for reviewer is used up until 3:00 PM/);
  assert.equal(warnings.length, 2);
  const [warning, reached, unavailable] = healthLines(current, { now: NOW }).filter(row => row.group === 'Codex quotas');
  assert.equal(warning.label, 'build-a, build-b +2');
  assert.equal(warning.bad, true);
  assert.match(warning.details[0], /build-a, build-b, coder and designer/);
  assert.match(warning.details[1], /81% used/);
  assert.match(reached.summary, /^Quota reached · resets at 3:00 PM/);
  assert.equal(unavailable.summary, 'No recent quota reading');
  assert.equal(unavailable.bad, false);
});

test('Health shows missing release review roles beside queue scheduling warnings', () => {
  const build = 'Queue wakes have several Build agents and no Build coordinator.';
  const audit = 'Theseus Build has no eligible Audit agent. Give one agent the Audit role in Team.';
  const preview = 'Theseus Build has no eligible Design agent. Give one agent the Design role in Team.';
  assert.deepEqual(healthProblems(answer({ queue_build_warning: build, queue_review_warnings: [audit, preview] }), { now: NOW }),
    [build, audit, preview]);
});

test('Health lists shared Audit holders outside the warnings', async () => {
  const doc = miniDocument();
  const host = doc.createElement('div');
  const report = answer({ queue_audit: 'Auditor (primary), Carbon' });
  const page = new HealthPage({ host, doc, read: async () => report, now: () => NOW });
  await page.load();
  assert.equal(host.querySelector('[data-key=queue-audit]').querySelector('summary').text,
    'Audit: Auditor (primary), Carbon');
  assert.deepEqual(healthProblems(report, { now: NOW }), []);
});

test('Health shows decimal disk space, the power source, and low readings', () => {
  const sample = { ...answer().machine, disk_free_bytes: 49_990_000_000,
    disk_floor_bytes: 50_000_000_000, disk_drop_gb_per_min: 3.4, power_source: 'battery',
    battery_percent: 29, battery_floor_percent: 30, sample_ms: NOW };
  const current = answer({ machine: sample });
  assert.deepEqual(healthProblems(current, { now: NOW }), [
    'The Mac has 49.9 GB free, under its 50 GB floor.', 'The Mac is on battery at 29%.',
  ]);
  const rows = healthLines(current, { now: NOW });
  assert.equal(rows.find(line => line.key === 'disk').summary, '49.9 GB free · 50 GB floor · dropping 3.4 GB/min');
  assert.equal(rows.find(line => line.key === 'power').summary, 'On battery · 29%');
  const plugged = answer({machine: {...sample, power_source: 'ac', battery_percent: 64, charging: true}});
  assert.equal(healthLines(plugged).find(line => line.key === 'power').summary, 'Charging · 64%');
  const stale = answer({machine: {...sample, sample_stale: true}});
  assert.deepEqual(healthProblems(stale, { now: NOW }), []);
  assert.match(healthLines(stale).find(line => line.key === 'disk').summary, /stale$/);
});

test('Health says what the passkey helper checks and what each problem means', () => {
  const unusable = "The passkey helper isn't working, so no one can sign in or make a passkey from another device.";
  for (const [status, summary] of [['ready', 'Ready · webauthn 3.0.1'], ['missing', 'Not installed'],
    ['invalid-pin', 'Wrong version installed'], ['wrong-version', 'Wrong version installed'], ['invalid-reply', 'Not answering'],
    ['refused', 'Not answering'], ['timeout', 'Not answering'], ['unavailable', 'Not answering']]) {
    const current = answer({ passkey_helper: { status, version: '3.0.1' } });
    assert.deepEqual(healthProblems(current), status === 'ready' ? [] : [unusable]);
    const row = healthLines(current).find(line => line.key === 'passkey-helper');
    assert.deepEqual(row, { group: 'Theseus', key: 'passkey-helper', label: 'Passkey helper', summary, bad: status !== 'ready',
      details: ['It checks each passkey sign-in from a phone or another computer.', 'To fix it, follow docs/passkey-helper.md.'] });
  }
});

test('Health shows the release age and puts Core\'s gap warning under Needs attention', () => {
  const age = minutes => ({ release: 168, deployed_ms: NOW - minutes * MIN, items: [212], minutes_since: minutes });
  const recent = answer({ release: age(39) });
  const stale = answer({ release: age(41), release_gap: 'No release in 41 min; 1 approved item waiting' });
  assert.deepEqual(healthProblems(recent, { now: NOW }), []);
  assert.deepEqual(healthProblems(stale, { now: NOW }), [stale.release_gap]);
  for (const [value, minutes] of [[recent, 39], [stale, 41]]) {
    const line = healthLines(value, { now: NOW }).find(row => row.key === 'release');
    assert.ok(line.summary.endsWith(`${minutes} min ago`));
    assert.equal(line.bad, value === stale);
  }
});

test('Mail watcher shows running, retrying and the reason when stopped', () => {
  const sample = { started_ms: NOW - 20 * MIN, since_ms: NOW - 9 * MIN, last_email_posted_ms: NOW - 16 * MIN };
  for (const [state, red, reason, summary] of [
    ['watching', false, null, /^Running since .* · Last email posted /],
    ['retrying', false, null, /^Retrying since .* · Last email posted /],
    ['retrying', true, null, /^Retrying since .* · Last email posted /],
    ['stopped', true, 'Gmail rejected the app password.', /^Stopped · Gmail rejected the app password · Last email posted /],
  ]) {
    const current = answer({ mail_watcher: { ...sample, state, red, reason } });
    const line = healthLines(current, { now: NOW }).find(row => row.key === 'mail-watcher');
    assert.equal(line.label, 'Mail watcher');
    assert.equal(line.bad, red);
    assert.match(line.summary, summary);
    const problems = healthProblems(current, { now: NOW });
    assert.equal(problems.length, red ? 1 : 0);
    if (state === 'stopped') assert.deepEqual(problems, ['Mail watcher: Stopped · Gmail rejected the app password.']);
    else if (red) assert.match(problems[0], /^Mail watcher: Retrying since /);
  }
});

test('Signal retries and unconfirmed receipts are visible in Health', () => {
  const value = answer({ red: ['owner_signal'], owner_signal: { queued: 1, sending: 1, retrying: 1, unconfirmed: 1 } });
  assert.deepEqual(healthProblems(value, { now: NOW }), ['Signal to Tony: 1 message will try again, and 1 may not have arrived.']);
  const line = healthLines(value, { now: NOW }).find(item => item.key === 'owner-signal');
  assert.equal(line.bad, true);
  assert.equal(line.summary, '1 waiting to send · 1 sending · 1 will try again · 1 may not have arrived');
  assert.match(line.details[0], /up to an hour/);
  assert.match(line.details[1], /check the board for the question or current Health/);
  const retries = answer({ red: ['owner_signal'], owner_signal: { retrying: 2 } });
  assert.deepEqual(healthProblems(retries, { now: NOW }), ['Signal to Tony: 2 messages will try again.']);
  const quiet = answer({ owner_signal: { unconfirmed: 1 } });
  assert.deepEqual(healthProblems(quiet, { now: NOW }), []);
  const quietLine = healthLines(quiet, { now: NOW }).find(item => item.key === 'owner-signal');
  assert.equal(quietLine.bad, false);
  assert.equal(quietLine.summary, '1 may not have arrived');
  assert.deepEqual(quietLine.details, [line.details[1]]);
});

test('Signal counts and retry alerts stay with their own recipients', () => {
  const value = answer({
    red: ['owner_signal'],
    owner_signal: { recipients: [
      { recipient: 'tony', name: 'Tony', queued: 1 },
      { recipient: 'fixture-person', name: 'Cynthia', retrying: 2, unconfirmed: 1 },
    ] },
  });
  assert.deepEqual(healthProblems(value), ['Signal to Cynthia: 2 messages will try again, and 1 may not have arrived.']);
  const rows = healthLines(value, { now: NOW }).filter(row => row.key.startsWith('owner-signal'));
  assert.deepEqual(rows.map(row => [row.label, row.summary, row.bad]), [
    ['Signal to Tony', '1 waiting to send', false],
    ['Signal to Cynthia', '2 will try again · 1 may not have arrived', true],
  ]);
  assert.match(rows[1].details[1], /reaches Cynthia twice\. If it isn't on Cynthia's phone/);
});

test('the runner is a problem when Core says it is red, not by its state alone', () => {
  const stopped = answer({ runner: runner('stopped') });
  assert.deepEqual(healthProblems(stopped, { now: NOW }), [], 'a stopped runner Core does not call red is said on its line only');
  assert.equal(healthLines(stopped, { now: NOW })[0].bad, false);
  const red = { ...stopped, red: ['runner'] };
  assert.match(healthProblems(red, { now: NOW })[0], /^The agent runner was stopped at .+ and has not come back, so no wakes are going out\.$/);
  assert.equal(healthLines(red, { now: NOW })[0].bad, true);
  const paused = answer({ red: ['runner'], runner: runner('paused', { reason: 'operator_pause', why: 'an operator paused it' }) });
  assert.match(healthProblems(paused, { now: NOW })[0], /because an operator paused it, so no wakes are going out\./);
});

test('an agent that cannot be woken says why, in Core\'s words, at the top and on its line', () => {
  const why = "the helper that puts a wake in the Codex app's queue failed (it exited with an error)";
  const page = answer({ red: ['failing:codex-a'], agents: [agent('codex-a', { waiting: 12, failing: failing('broker_exit', why) })] });
  const [problem] = healthProblems(page, { now: NOW });
  assert.match(problem, /^codex-a can't be woken: every wake since .+ failed \(5 times\)\. Why: the helper that puts a wake in the Codex app's queue failed \(it exited with an error\)\. 12 messages are waiting for codex-a\. Its wakes go through the Codex app's queue/);
  const line = healthLines(page, { now: NOW }).find(item => item.key === 'agent:codex-a');
  assert.equal(line.bad, true);
  assert.match(line.details[0], /^Every wake since .+ failed \(5 times\)\. Why: the helper that puts/);
  assert.doesNotMatch(healthProblems(answer({ agents: [agent('codex-a')] }), { now: NOW }).join(' '), /Why:/, 'an agent that is not failing says no why');
});

test('an agent not answering is said from Health\'s own facts, never what the scheduler will do', () => {
  const page = answer({ red: ['parked:hosted-a'], agents: [agent('hosted-a', { route: 'codex_hosted', waiting: 2, not_answering: { count: 3, since_ms: NOW - 30 * MIN } })] });
  const line = healthLines(page, { now: NOW }).find(item => item.key === 'agent:hosted-a');
  assert.equal(line.bad, true);
  assert.match(line.details[0], /^Its last 3 wakes reached it and it has not answered since .+\.$/);
  assert.doesNotMatch(line.details.join(' '), /woken only|new work/, 'the scheduler keeps its own count, so the page does not say when it wakes');
  // A turn Codex failed is a wake that did not get through, with Codex's code as why (health.py).
  const failed = answer({ red: ['failing:hosted-a'], agents: [agent('hosted-a', { route: 'codex_hosted', failing: failing('serverOverloaded', 'its Codex turn failed (server overloaded)', { outcome: 'failed', count: 3 }) })] });
  assert.match(healthProblems(failed, { now: NOW })[0], /^hosted-a can't be woken: no wake since .+ has got through \(3 times\)\. Why: its Codex turn failed \(server overloaded\)\.$/);
});

test('only a wake helper that could not start Codex or got no answer asks whether the ChatGPT app is open', () => {
  // Core says which (failing.ask_app_open); an answer from a Core that predates it asks, as before.
  const question = /look there first: is the ChatGPT app open\?/;
  const words = 'the Codex app is now version 0.167.0-alpha.3.2, but Theseus has been reviewed only with version 0.163.0-alpha.10.2: a new Codex version needs a review before wakes resume';
  const updated = answer({ red: ['failing:codex-a'], agents: [agent('codex-a', { failing: failing('codex_version:0.167.0-alpha.3.2:0.163.0-alpha.10.2', words, { ask_app_open: false }) })] });
  const [problem] = healthProblems(updated, { now: NOW });
  assert.match(problem, /Why: the Codex app is now version 0\.167\.0-alpha\.3\.2, but Theseus has been reviewed only with version 0\.163\.0-alpha\.10\.2: a new Codex version needs a review before wakes resume\.$/);
  assert.doesNotMatch(problem, question);
  const spawn = answer({ red: ['failing:codex-a'], agents: [agent('codex-a', { failing: failing('codex_spawn', 'the Codex app-server could not be started', { ask_app_open: true }) })] });
  assert.match(healthProblems(spawn, { now: NOW })[0], question);
  const older = answer({ red: ['failing:codex-a'], agents: [agent('codex-a', { failing: failing('broker_exit', 'the helper failed') })] });
  assert.match(healthProblems(older, { now: NOW })[0], question);
  const mixed = answer({ agents: [agent('a', { failing: failing('codex_spawn', 'x', { ask_app_open: true }) }), agent('b', { failing: failing('codex_spawn', 'x', { ask_app_open: false }) })] });
  assert.doesNotMatch(healthProblems(mixed, { now: NOW })[0], question, 'a group asks only when every agent in it does');
});

test('agents whose failures began together for one reason are said together; another reason is said apart', () => {
  const deadline = failing('deadline', 'the Codex app did not answer in time');
  const same = answer({ agents: [agent('a', { failing: deadline }), agent('b', { failing: { ...deadline, since_ms: deadline.since_ms + MIN } })] });
  const together = healthProblems(same, { now: NOW });
  assert.equal(together.length, 1);
  assert.match(together[0], /^a and b can't be woken: .+ Why: the Codex app did not answer in time\. Their failures began together/);
  const apart = answer({ agents: [agent('a', { failing: deadline }), agent('b', { failing: failing('broker_exit', 'the helper failed', { since_ms: deadline.since_ms + MIN }) })] });
  assert.equal(healthProblems(apart, { now: NOW }).length, 2, 'the same moment, different reasons: two causes');
});

class ClassList {
  constructor() { this.names = new Set(); }
  toggle(name, on) { if (on) this.names.add(name); else this.names.delete(name); }
  contains(name) { return this.names.has(name); }
}
const link = () => ({ classList: new ClassList(), textContent: 'Health', attributes: {},
  getAttribute(key) { return this.attributes[key] ?? null; }, setAttribute(key, value) { this.attributes[key] = value; }, removeAttribute(key) { delete this.attributes[key]; } });

test('the host alert comes before other Health problems and clears independently', () => {
  const report = answer({ red: ['runner', 'host_attention'], runner: runner('stopped'),
    host_attention: { actor_id: 'tony-hands', set_ms: NOW - MIN, text: 'The Mac needs space.' } });
  assert.equal(healthProblems(report, { now: NOW })[0], 'tony-hands · 8:59 AM — The Mac needs space.');
  assert.match(healthProblems(report)[1], /runner/);
  delete report.host_attention;
  assert.match(healthProblems(report)[0], /runner/);
});

test('only host attention overrides the waiting icon, including during a late Health read', async () => {
  let href = '/favicon.svg', changed, resolve;
  const icon = { getAttribute: () => href, setAttribute: (_, value) => { href = value; } };
  const doc = {
    head: { querySelector: () => icon }, documentElement: {},
    defaultView: { getComputedStyle: () => ({ getPropertyValue: () => '#e2b45f' }),
      MutationObserver: class { constructor(fn) { changed = fn; } observe() {} } },
    createElement: () => ({ getContext: () => null }),
  };
  const waiting = waitingFavicon(doc);
  const light = new HealthLight({ link: { ...link(), ownerDocument: doc }, feed: () => 'live',
    read: () => new Promise(done => { resolve = done; }) });
  const commit = (seq, ...red) => light.heard({ kind: 'commit', seq, health: { seq, red } });
  commit(1, 'owner_posts');
  assert.equal(href, '/favicon.svg');
  waiting(true);
  const gold = href;
  const pending = light.load();
  commit(2, 'owner_posts', 'host_attention');
  const alert = href;
  assert.match(decodeURIComponent(alert), /fill="#e5484d"/);
  waiting(false);
  waiting(true);
  changed();
  resolve({ commit_seq: 1, red: [] });
  await pending;
  assert.equal(href, alert);
  commit(3, 'owner_posts');
  assert.equal(href, gold);
  commit(4, 'host_attention');
  waiting(false);
  assert.equal(href, alert);
  commit(5);
  assert.equal(href, '/favicon.svg');
  const previous = new HealthLight({ link: { ...link(), ownerDocument: doc },
    read: async () => ({ commit_seq: 4, red: ['host_attention'] }) });
  await previous.load();
  assert.equal(href, '/favicon.svg');
});

test('the Health link lights while anything is red and goes quiet when nothing is', async () => {
  let reply = { red: ['failing:codex-a'] };
  const node = link();
  const light = new HealthLight({ link: node, read: async () => reply });
  await light.load();
  assert.equal(node.textContent, LIT_WORDS);
  assert.equal(LIT_WORDS, 'Health · needs attention');
  assert.equal(node.classList.contains('red'), true);
  assert.equal(node.attributes['aria-label'], 'Health: something needs attention');
  reply = { red: [] };
  await light.load();
  assert.equal(node.textContent, 'Health');
  assert.equal(node.classList.contains('red'), false);
  assert.equal(node.attributes['aria-label'], undefined);
});

test('a link that cannot read what is red says it could not check, never quiet', async () => {
  assert.equal(UNREAD_WORDS, "Health · couldn't check");
  const unread = node => {
    assert.equal(node.textContent, UNREAD_WORDS);
    assert.equal(node.classList.contains('red'), true, 'in the alert colour: something may be red that it cannot see');
    assert.equal(node.attributes['aria-label'], 'Health: it could not be checked, so something may need attention');
  };
  // The first read fails: the link has never been told that nothing is red.
  const first = link();
  assert.equal(await new HealthLight({ link: first, read: async () => { throw new Error('Unsupported view'); } }).load(), false);
  unread(first);
  // An answer with no list of what is red is a failed read, not a quiet one.
  for (const reply of [{ instance_id: 'x' }, { error: { code: 'UNKNOWN_VIEW' } }, { red: 'runner' }, null]) {
    const node = link();
    await new HealthLight({ link: node, read: async () => reply }).load();
    unread(node);
  }
  // Quiet, then every read fails: it does not stay quiet.
  let reply = { red: [] }, fail = false;
  const node = link();
  const light = new HealthLight({ link: node, read: async () => { if (fail) throw new Error('BUSY'); return reply; } });
  assert.equal(await light.load(), true);
  assert.equal(node.textContent, 'Health');
  fail = true;
  await light.load();
  await light.load();
  unread(node);
  // Lit, then a read fails: it says it could not check, not what it last read.
  fail = false; reply = { red: ['runner'] };
  await light.load();
  assert.equal(node.textContent, LIT_WORDS);
  fail = true;
  await light.load();
  unread(node);
  // A read that answers again says what it answers.
  fail = false; reply = { red: [] };
  await light.load();
  assert.equal(node.textContent, 'Health');
  assert.equal(node.classList.contains('red'), false);
});

const tick = () => new Promise(resolve => setImmediate(resolve));
const shown = node => [node.textContent, node.classList.contains('red')];
// A light whose reads the test answers one by one, and a feed the test moves.
function harness() {
  const answers = [], node = link();
  let feed = 'live';
  const light = new HealthLight({ link: node, feed: () => feed, read: () => new Promise((resolve, reject) => answers.push({ resolve, reject })) });
  return { light, node, answers, setFeed: state => { feed = state; } };
}

test('on a current server the link follows what is red with each commit from the feed, and reads nothing for it', async () => {
  const { light, node, answers } = harness();
  light.heard({ kind: 'state', state: 'live', seq: 4, health: { red: [], seq: 4 } });
  assert.deepEqual(shown(node), ['Health', false]);
  light.heard({ kind: 'commit', seq: 5, health: { red: ['runner'], seq: 5 } });
  assert.deepEqual(shown(node), [LIT_WORDS, true]);
  light.heard({ kind: 'commit', seq: 6, health: { red: [], seq: 6 } });
  assert.deepEqual(shown(node), ['Health', false]);
  assert.equal(answers.length, 0, 'no read');
  // What is red for another commit is not what is red for this one: it is read.
  light.heard({ kind: 'commit', seq: 7, health: { red: [], seq: 6 } });
  assert.equal(answers.length, 1);
  answers[0].resolve({ red: ['failing:a'], commit_seq: 7 });
  await tick();
  assert.deepEqual(shown(node), [LIT_WORDS, true]);
});

test('reads that each answer red, each overlapped by a commit, light the link (the reviewer\'s starved reads)', async () => {
  // A server whose feed does not say what is red: one read per commit, and
  // under load a commit lands during every read.
  const { light, node, answers } = harness();
  light.heard({ kind: 'state', state: 'live', seq: 1 });
  answers[0].resolve({ red: [], commit_seq: 1 });
  await tick();
  assert.deepEqual(shown(node), ['Health', false]);
  for (let seq = 2; seq <= 21; seq++) {
    light.heard({ kind: 'commit', seq });
    await tick();
    light.heard({ kind: 'commit', seq: seq + 100 });
    answers[answers.length - 1].resolve({ red: ['runner'], commit_seq: seq });
    await tick();
    assert.deepEqual(shown(node), [LIT_WORDS, true], `read ${seq} answered red`);
  }
  // A server that does not name the commit: the commit known when the read began.
  const old = harness();
  old.light.heard({ kind: 'commit', seq: 3 });
  old.light.heard({ kind: 'commit', seq: 4 });
  old.answers[0].resolve({ red: ['runner'] });
  await tick();
  assert.deepEqual(shown(old.node), [LIT_WORDS, true], 'taken as of the commit known when it began, and shown');
  assert.equal(old.answers.length, 2, 'then read again for the commit that came during it');
  old.answers[1].resolve({ red: [] });
  await tick();
  assert.deepEqual(shown(old.node), ['Health', false]);
});

test('an answer older than the one shown is never shown', async () => {
  const { light, node, answers } = harness();
  light.load();
  light.heard({ kind: 'commit', seq: 9, health: { red: ['runner'], seq: 9 } });
  answers[0].resolve({ red: [], commit_seq: 8 }); // read before the commit that made the runner red
  await tick();
  assert.deepEqual(shown(node), [LIT_WORDS, true]);
  assert.equal(light.best.seq, 9);
  // A read at the same commit is taken: Core settled that commit before it was read.
  light.load();
  answers[1].resolve({ red: [], commit_seq: 9 });
  await tick();
  assert.deepEqual(shown(node), ['Health', false]);
});

test('when the feed comes back, an answer from before it dropped is never shown as all clear (the reviewer\'s reconnect)', async () => {
  const { light, node, answers, setFeed } = harness();
  light.heard({ kind: 'state', state: 'live', seq: 1, health: { red: [], seq: 1 } });
  assert.deepEqual(shown(node), ['Health', false]);
  setFeed('down');
  light.heard({ kind: 'state', state: 'down' });
  assert.deepEqual([...shown(node), node.attributes['aria-label']], [UNREAD_WORDS, true, 'Health: it could not be checked, so something may need attention']);
  assert.deepEqual(healthProblems(answer(), { now: NOW, feed: 'down' }), ['This page has lost its live connection to the server, so what it shows may be out of date.'], 'and the page agrees');
  // Back on a current server: the first number says what is red at once.
  setFeed('live');
  light.heard({ kind: 'state', state: 'live', seq: 5, health: { red: ['runner'], seq: 5 } });
  light.heard({ kind: 'commit', seq: 5, health: { red: ['runner'], seq: 5 } });
  assert.deepEqual(shown(node), [LIT_WORDS, true]);
  assert.equal(answers.length, 0);
  // Back on a server whose feed does not say: not the old answer, but "checking" until a read says.
  setFeed('down'); light.heard({ kind: 'state', state: 'down' });
  setFeed('live');
  light.heard({ kind: 'state', state: 'live', seq: 8 });
  assert.deepEqual(shown(node), [CHECKING_WORDS, false], 'nothing read since it came back');
  light.heard({ kind: 'commit', seq: 8 });
  answers[0].resolve({ red: [], commit_seq: 8 });
  await tick();
  assert.deepEqual(shown(node), ['Health', false]);
  // Back with no commit missed: the answer it has is the answer at that commit.
  setFeed('down'); light.heard({ kind: 'state', state: 'down' });
  setFeed('live'); light.heard({ kind: 'state', state: 'live', seq: 8 });
  assert.deepEqual(shown(node), ['Health', false]);
  assert.equal(answers.length, 1);
  // No feed offered: reads are what the link has, as for the page, which calls that no problem.
  const none = new HealthLight({ link: link(), read: async () => ({ red: [] }) });
  await none.load();
  assert.equal(none.link.textContent, 'Health');
  assert.deepEqual(healthProblems(answer(), { now: NOW, feed: null }), []);
});

test('what the link says is one pure function of what it has', () => {
  const quiet = { seq: 5, red: [] }, lit = { seq: 5, red: ['runner'] };
  const cases = [
    [{ best: null, known: -1, floor: -1, failed: false, feed: null }, 'checking'],
    [{ best: null, known: -1, floor: -1, failed: true, feed: null }, 'unread'],
    [{ best: quiet, known: 5, floor: 5, failed: false, feed: 'down' }, 'unread'],
    [{ best: quiet, known: 5, floor: 6, failed: false, feed: 'live' }, 'checking'],
    [{ best: quiet, known: 7, floor: 5, failed: false, feed: 'live' }, 'quiet'],
    [{ best: quiet, known: 7, floor: 5, failed: true, feed: 'live' }, 'unread'],
    [{ best: quiet, known: 5, floor: 5, failed: true, feed: 'live' }, 'quiet'],
    [{ best: quiet, known: 5, floor: -1, failed: true, feed: null }, 'unread'],
    [{ best: lit, known: 5, floor: 5, failed: false, feed: 'live' }, 'lit'],
  ];
  for (const [facts, said] of cases) assert.equal(standing(facts), said, JSON.stringify(facts));
});

test('a server with no live feed says on its line what that costs', () => {
  const server = live_feed => healthLines(answer({ server: { started_ms: NOW - MIN, pid: 1, live_feed }, schema_version: '30' }), { now: NOW, feed: null }).find(item => item.key === 'server');
  assert.match(server(false).summary, /no live updates$/);
  assert.match(server(false).details[1], /^Without live updates, this page and the Health link read again when opened or shown, and a runner that stops answering is told to the team by the next act/);
  assert.deepEqual(server(true).details, ['It serves database version 30.']);
});

test('the Mac\'s load or core count that could not be read is said, never left out or called light', () => {
  const noLoad = healthLines(answer({ machine: { load: null, cpus: 8 } }), { now: NOW }).find(item => item.key === 'machine');
  assert.ok(noLoad, 'the Mac has a line');
  assert.equal(noLoad.summary, 'Its load could not be read · 8 cores');
  assert.equal(noLoad.bad, false);
  assert.deepEqual(healthProblems(answer({ machine: { load: null, cpus: 8 } }), { now: NOW }), []);
  const noCores = healthLines(answer({ machine: { load: [9, 9, 9], cpus: null } }), { now: NOW }).find(item => item.key === 'machine');
  assert.equal(noCores.summary, 'Load 9 on a core count that could not be read · how busy is not known');
  assert.equal(noCores.bad, false);
  const missing = healthLines(answer({ machine: undefined }), { now: NOW }).find(item => item.key === 'machine');
  assert.equal(missing.summary, 'Its load could not be read · a core count that could not be read');
  const busy = healthLines(answer({ machine: { load: [9, 9, 9], cpus: 8 } }), { now: NOW }).find(item => item.key === 'machine');
  assert.deepEqual([busy.summary, busy.bad], ['Load 9 on 8 cores · overloaded', true]);
});

class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.textContent = ''; this.className = ''; this.dataset = {}; this.attributes = {}; }
  get childNodes() { return this.children; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this.attributes[key] = value; }
  querySelectorAll() { return []; }
}
const texts = node => [node.textContent, ...node.children.flatMap(texts)].filter(Boolean);

test('Health draws retained disk samples with a gap for missed samples', async () => {
  const host = new Node('section');
  const strokes = [];
  const context = { beginPath() {}, moveTo(x, y) { strokes.push(['start', y]); }, lineTo(x, y) { strokes.push(['line', y]); },
    fillRect() {}, stroke() {}, save() {}, restore() {}, setLineDash(pattern) { strokes.push(['dash', pattern]); } };
  const doc = {
    createElement(tag) {
      const node = new Node(tag);
      if (tag === 'canvas') node.getContext = () => context;
      return node;
    },
    defaultView: { getComputedStyle: () => ({ getPropertyValue: () => '#2f6db0' }) },
  };
  const samples = [[NOW - 8 * MIN, 50e9], [NOW - 7 * MIN, 49e9], [NOW - MIN, 48e9], [NOW, 52e9]];
  const page = new HealthPage({ host, doc, read: async () => answer({ machine: { disk_history: samples, disk_floor_bytes: 40e9 } }) });
  await page.load();
  const descend = node => typeof node === 'string' ? [] : [node, ...node.children.flatMap(descend)];
  const trend = descend(host).find(node => node.className === 'health-disk-trend');
  assert.equal(trend.attributes['aria-label'], 'Free disk space over 8 minutes: 50.0 to 52.0 GB, 40 GB floor');
  assert.deepEqual(strokes.slice(0, 3), [['dash', [5, 5]], ['start', 46], ['line', 46]]);
  assert.deepEqual(strokes.slice(3).map(([kind]) => kind), ['start', 'line', 'start', 'line']);
  assert.ok(strokes.slice(3).every(([, y]) => y < 46));
});

test('Health puts role chips on the matching agent and refreshes them in place', async () => {
  const host = new Node('section');
  let roles = ['build', 'audit'];
  const page = new HealthPage({ host, doc: { createElement: tag => new Node(tag) },
    read: async () => answer({ agents: [agent('builder', { roles }), agent('other', { roles: [] })] }) });
  const descend = node => typeof node === 'string' ? [] : [node, ...node.children.flatMap(descend)];
  const chips = name => {
    const row = descend(host).find(node => node.dataset?.key === `agent:${name}`);
    return descend(row).filter(node => node.className.startsWith('agent-role-chip '))
      .map(node => [node.textContent, node.className]);
  };
  await page.load();
  assert.deepEqual(chips('builder'), [['Build', 'agent-role-chip agent-blue'], ['Audit', 'agent-role-chip agent-rose']]);
  assert.deepEqual(chips('other'), []);
  roles = ['preview'];
  await page.load();
  assert.deepEqual(chips('builder'), [['Design', 'agent-role-chip agent-cyan']]);
});

test('Health says recent contention plainly and clears it when the counts expire', { timeout: 1000 }, async () => {
  const host = new Node('section');
  let reads = 0;
  const cleared = new Promise(resolve => {
    host.replaceChildren = (...nodes) => {
      host.children = nodes;
      if (texts(host).includes('None in the last minute')) resolve();
    };
  });
  const page = new HealthPage({ host, doc: { createElement: tag => new Node(tag) }, read: async () => {
    const active = ++reads === 1;
    return answer({ server: { started_ms: NOW, live_feed: true, database_busy_last_minute: Number(active),
      read_contention: { lane_refusals: Number(active), longest_wait_ms: active ? 5010 : 0 },
      contention_refresh_in_ms: active ? 10 : null } });
  } });
  await page.load();
  assert.ok(texts(host).includes('1 read turned away · 1 busy reply in the last minute'));
  assert.ok(texts(host).includes('The database was briefly busy: 1 read turned away.'));
  await cleared;
  assert.ok(!texts(host).some(line => line.startsWith('The database was briefly busy')));
  assert.equal(reads, 2);
});

test('a quiet Health page shows the next passkey sample without a commit or tab change', { timeout: 1000 }, async () => {
  const host = new Node('section');
  let reads = 0, refresh;
  const failed = new Promise(resolve => { refresh = resolve; });
  const words = "The passkey helper isn't working, so no one can sign in or make a passkey from another device.";
  host.replaceChildren = (...nodes) => {
    host.children = nodes;
    if (texts(host).includes(words)) refresh();
  };
  const page = new HealthPage({ host, doc: { createElement: tag => new Node(tag), visibilityState: 'visible' }, read: async () => {
    const first = ++reads === 1;
    return answer({ commit_seq: 1, passkey_helper: first
      ? { status: 'ready', version: 'fixture', checked_ms: NOW }
      : { status: 'missing', checked_ms: NOW + 10 },
    server: { started_ms: NOW, live_feed: true, passkey_refresh_in_ms: first ? 10 : null } });
  } });
  await page.load();
  assert.ok(!texts(host).includes(words));
  await failed;
  assert.equal(reads, 2);
  assert.equal(page.seq, 1);
});

test('a failed scheduled Health read retries the passkey sample on the quiet page', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const host = new Node('section');
  const doc = { createElement: tag => new Node(tag), visibilityState: 'visible' };
  let reads = 0;
  const page = new HealthPage({ host, doc, read: async () => {
    const attempt = ++reads;
    if (attempt === 2) throw new Error('Health is busy.');
    const first = attempt === 1;
    return answer({ commit_seq: 1, passkey_helper: first
      ? { status: 'ready', version: 'fixture', checked_ms: NOW }
      : { status: 'missing', checked_ms: NOW + 300000 },
    server: { started_ms: NOW, live_feed: true, passkey_refresh_in_ms: first ? 300000 : null } });
  } });
  await page.load();
  t.mock.timers.tick(300000);
  await Promise.resolve();
  assert.ok(texts(host).includes('Health is busy. What is shown is from the last read.'));
  t.mock.timers.tick(4999);
  assert.equal(reads, 2);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(reads, 3);
  assert.equal(page.seq, 1);
  assert.ok(texts(host).includes("The passkey helper isn't working, so no one can sign in or make a passkey from another device."));
  assert.ok(!texts(host).includes('Health is busy. What is shown is from the last read.'));
});

test('a health answer that does not say what is red is a failed read, never "everything is working"', async () => {
  // First the answers an unchecked page would call healthy: no list of what is red, or no list of agents.
  for (const reply of [{ runner: { live: true }, agents: [] }, { red: [], runner: { live: true } }, { instance_id: 'x' }, { red: [], agents: [] }]) {
    const host = new Node('section');
    const page = new HealthPage({ host, read: async () => reply, doc: { createElement: tag => new Node(tag) } });
    assert.equal(await page.load(), false, JSON.stringify(reply));
    const said = texts(host).join(' ');
    assert.doesNotMatch(said, /Everything is working/);
    assert.match(said, /^Health could not be read/);
  }
  const host = new Node('section');
  const page = new HealthPage({ host, read: async () => answer(), doc: { createElement: tag => new Node(tag) } });
  assert.equal(await page.load(), true);
  assert.match(texts(host).join(' '), /Everything is working/);
});

test('the Health page says it is reading again, never "everything is working", from an answer older than the feed\'s return', async () => {
  const host = new Node('section'), reads = [];
  let feed = 'live';
  const page = new HealthPage({ host, feed: () => feed, read: () => new Promise(resolve => reads.push(resolve)), doc: { createElement: tag => new Node(tag) } });
  page.heard({ kind: 'state', state: 'live', seq: 3 });
  const first = page.load();
  reads[0](answer({ commit_seq: 3 }));
  await first;
  assert.match(texts(host).join(' '), /Everything is working/);
  feed = 'down'; page.heard({ kind: 'state', state: 'down' });
  assert.match(texts(host).join(' '), /lost its live connection/);
  feed = 'live'; page.heard({ kind: 'state', state: 'live', seq: 6 });
  const said = texts(host).join(' ');
  assert.doesNotMatch(said, /Everything is working/);
  assert.match(said, /reading Health again now that its live connection is back/);
  const second = page.load();
  reads[1](answer({ commit_seq: 6 }));
  await second;
  assert.match(texts(host).join(' '), /Everything is working/);
});

test('a release from a merged train says no release check ran here and what its judgment says, never that checks passed', () => {
  const details = release => healthLines(answer({ release: { release: 76, commit: 'a'.repeat(40), deployed_ms: NOW - 5 * MIN, items: [481], source: 'deploy', ...release } }), { now: NOW })
    .find(item => item.key === 'release').details;
  // The view's answer for each record a deploy writes (aim_next/health.py): an ordinary train pending, then judged; a
  // train judged before its merge.
  assert.deepEqual(details({ check: null, train: { kind: 'ordinary', judgment: 'pending', succeeded: null, total: null } }),
    ['It came from a merged train, so no release check ran here.', 'Its hosted judgment is still pending.', 'It shipped pipeline item 481.']);
  assert.deepEqual(details({ check: null, train: { kind: 'ordinary', judgment: 'judged', succeeded: 1, total: 2 } }),
    ['It came from a merged train, so no release check ran here.', 'Its hosted judgment: 1 of 2 runs and checks succeeded.', 'It shipped pipeline item 481.']);
  assert.deepEqual(details({ check: null, train: { kind: 'judged-first', judgment: 'judged', succeeded: 3, total: 3 } }),
    ['It came from a merged train judged before its merge, so no release check ran here.', 'That judgment: 3 of 3 runs and checks succeeded.', 'It shipped pipeline item 481.']);
  // A check that kept no counts, as an older server's answer for a train's record has, says no summary was kept.
  assert.deepEqual(details({ check: { finished_ms: null, commit: null, python: null, node: null, native: null } }),
    ['No release check summary was kept for it.', 'It shipped pipeline item 481.']);
  // The negative: a release check's record still says its counts passed, and a record with none says so.
  assert.match(details({ check: { finished_ms: null, commit: null, python: 1106, node: 740, native: { pass: 208, total: 208 } } })[0],
    /^Its release check: 1,106 Python, 740 Node and 208 of 208 browser checks passed\.$/);
  assert.equal(details({ check: null })[0], 'No release check summary was kept for it.');
});


test('1104 a committed replacement is visible for one day with its exact contexts and turns', () => {
  const replacement = { committed_ms: NOW, reason: 'Three completed turns left work pending without a CLI call.',
    old: { thread_id: 'context-old' }, new: { thread_id: 'context-new' }, turns: ['turn-a', 'turn-b', 'turn-c'] };
  const page = answer({ agents: [agent('hosted-a', { route: 'codex_hosted', execution: {
    state: 'idle', desired: 'running', replacement, recovery_state: 'committed' } })] });
  const line = now => healthLines(page, { now }).find(x => x.key === 'agent:hosted-a');
  for (const age of [0, 24 * 60 * MIN - 1]) {
    const shown = line(NOW + age);
    assert.match(shown.summary, /context replaced/i);
    const details = shown.details.join(' ');
    for (const value of ['context-old', 'context-new', 'turn-a', 'turn-b', 'turn-c', replacement.reason]) assert.ok(details.includes(value), value);
  }
  for (const now of [NOW - 1, NOW + 24 * 60 * MIN]) {
    assert.doesNotMatch(line(now).summary, /context replaced/i);
    assert.doesNotMatch(line(now).details.join(' '), /context-old|turn-a/);
  }
});

test('1104 incomplete recovery is named separately and never claims a replacement', () => {
  const page = answer({ agents: [agent('hosted-a', { execution: {
    state: 'idle', desired: 'running', replacement: null, recovery_state: 'uncertain' } })] });
  const line = healthLines(page, { now: NOW }).find(x => x.key === 'agent:hosted-a');
  assert.doesNotMatch(line.summary, /context replaced/i);
  assert.match(line.details.join(' '), /recovery.*unconfirmed/i);
  assert.deepEqual(healthProblems(page, { now: NOW }), [], 'Core continues to own what is red');
});

test('1180: the attempt read diagnosis stays separate from delivered wake evidence', () => {
  const read = { category: 'complete', state: 'pending_intent', why: 'Pending page 2: the pending pages were read; this does not prove wake delivery' };
  const value = answer({ agents: [agent('hosted-a', { reached_ms: null, wake_read: read })] });
  const line = healthLines(value, { now: NOW }).find(item => item.key === 'agent:hosted-a');
  assert.ok(line.details.includes(read.why + '.'));
  assert.ok(line.details.includes('No wake has got through yet.'));
  assert.equal(line.bad, false, 'a read observation creates no Health red or delivery claim');
});

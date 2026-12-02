import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, extra = '0', mode = 'opening'] = process.argv.slice(2);
const latency = Number(extra);
assert.ok(['opening', 'separate'].includes(mode));
const { webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { latency, mode, samples: [] };
const target = 't-' + '1'.repeat(32), spare = 't-' + '2'.repeat(32), title = 'Opening sample';
const topicRef = { kind: 'topic', id: target }, scope = { topic_id: target };
const row = id => `#ol-topics-w1 a[data-topic-id="${id}"]`;
const section = id => `#messages > .reply-stack[data-stack="${id}"]`;
const topicDraft = 'Kept topic words', replyDraft = 'Kept reply words';
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const request = async (path, body) => {
    const response = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const { authority: { authority_id, authority_epoch } } = await request('bootstrap');
  const command = async (kind, target, args, revision = {}) => {
    const answer = await request('command', { v: 1, instance_id, operation_id: randomUUID(), kind, target, args,
      expected: { ...revision, authority: { authority_id, authority_epoch } } });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return answer.result;
  };
  const read = (name, args) => request('view', { name, args });
  const created = await control({ method: 'navigation_topics', topics: [{ id: target, title }, { id: spare, title: 'Other sample' }] });
  assert.ok(created.every(item => item.status === 'committed'));
  const oldest = created[0].result.message_id;
  for (let i = 0; i < 16; ++i) await command('message.post', scope, { body: 'Fixture dossier ' + i });
  const draft = (source_ref, body) => command('draft.save', { draft_id: randomUUID() }, {
    ...scope, source_ref, body, generation: randomUUID(), addressees: [], attachments: [], quotes: [],
  }, { draft_revision: 0 });
  const feed = await read('topic_dossiers', scope), first = feed.dossiers.slice(0, 2).map(row => row.root_id);
  assert.ok(!feed.dossiers.some(row => row.root_id === oldest), 'saved target is outside the initial page');
  await draft(topicRef, topicDraft);
  for (const id of first) await draft({ kind: 'message', id }, replyDraft + ' ' + id);

  browser = await webkit.launch({ executablePath: process.env.AIM_WEBKIT });
  report.browser = browser.version();
  const context = await browser.newContext({ viewport: { width: 1400, height: 860 }, reducedMotion: 'reduce' });
  context.setDefaultTimeout(12000);
  const page = await context.newPage();
  const traffic = [], faults = [];
  let loadingDocument = false;
  const documentLoad = async action => {
    loadingDocument = true;
    try { await action(); } finally { loadingDocument = false; }
  };
  page.on('pageerror', error => {
    // WebKit describes reads cancelled as a document leaves as access
    // control errors. Keep the observation and fail on other page errors.
    if (loadingDocument && /\/api\/view due to access control checks\.$/.test(error.message))
      report.departureCancellations = (report.departureCancellations ?? 0) + 1;
    else faults.push(error.message);
  });
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (path.startsWith('/api/')) traffic.push({ at: performance.now(), path, query: req.postDataJSON() });
  });
  if (latency) await page.route(/\/api\/(?:view|bootstrap|build)$/, async route => {
    const incoming = await route.fetch().catch(() => null);
    if (!incoming) return route.abort().catch(() => {});
    await delay(latency);
    await route.fulfill({ response: incoming }).catch(() => {});
  });
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const href = topic => origin + '/?topic=' + topic;
  const dots = page.locator('#outline button.ol-disclosure[aria-controls="ol-topics-w1"]');
  const showRows = async () => {
    await dots.waitFor();
    if (await dots.getAttribute('aria-expanded') !== 'true') await dots.click();
  };
  // Each clock starts in the browser at the real click or at navigation.
  const observe = ({ title, warm }) => {
    const start = event => {
      if (warm && !event.target.closest('[data-topic-id]')) return;
      document.removeEventListener('click', start, true);
      const times = window.openTimings = { start: warm ? performance.now() : 0 };
      const frame = () => {
        if (document.getElementById('topic-title')?.textContent === title) {
          times.heading ??= performance.now() - times.start;
          const list = document.getElementById('messages');
          const card = list.querySelector('.message-card');
          if (card?.getClientRects().length) {
            times.card ??= performance.now() - times.start;
            if (!list.inert && document.body.dataset.ready === 'true') times.usable ??= performance.now() - times.start;
          }
          const composer = document.getElementById('inline-writing-body');
          if (composer?.value === 'Kept topic words' && !composer.disabled) times.composer ??= performance.now() - times.start;
        }
        if ((!times.usable || !times.composer) && performance.now() - times.start < 12000) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    };
    if (warm) document.addEventListener('click', start, true); else start(null);
  };
  await page.addInitScript(observe, { title, warm: false });
  await documentLoad(() => page.goto(href(spare)));
  await ready(); await showRows();
  if (mode === 'opening') report.served = await verifyPencilBuild(page, pencilBuild(['topic-opening.mjs', 'in-place-navigation.mjs', 'card-replies.mjs']));
  const assertDrafts = async () => {
    await page.waitForFunction(({ first, topicDraft, replyDraft }) =>
      document.getElementById('inline-writing-body')?.value === topicDraft && first.every(id =>
        document.getElementById(`reply-${id}-writing-body`)?.value === replyDraft + ' ' + id), { first, topicDraft, replyDraft });
  };
  const sample = async (kind, action) => {
    const offset = traffic.length;
    await action();
    await page.waitForFunction(() => window.openTimings?.usable && window.openTimings?.composer);
    const { start, ...times } = await page.evaluate(() => window.openTimings);
    const initial = traffic.slice(offset);
    const opening = initial.filter(row => row.query?.name === 'topic_opening');
    if (mode === 'opening') {
      assert.equal(opening.length, 1, JSON.stringify(initial.map(row => row.query?.name ?? row.path)));
      if (kind === 'warm') {
        const build = initial.find(row => row.path === '/api/build');
        const bootstrap = initial.find(row => row.path === '/api/bootstrap');
        assert.ok(build && bootstrap);
        const dispatch = { opening: opening[0].at - build.at, bootstrap: bootstrap.at - build.at };
        assert.ok(Math.abs(dispatch.opening) < 100 && Math.abs(dispatch.bootstrap) < 100,
          'warm requests dispatched together: ' + JSON.stringify(dispatch));
      }
    } else assert.equal(opening.length, 0);
    await assertDrafts();
    report.samples.push({ kind, ...times, openingReads: opening.length });
  };
  for (let run = 0; run < 2; ++run) {
    await delay(350 + latency * 4);
    await page.evaluate(observe, { title, warm: true });
    await sample('warm', () => page.locator(row(target)).click());
    await sample('reload', () => documentLoad(() => page.reload()));
    await showRows(); await page.locator(row(spare)).click();
    await page.waitForFunction(() => document.body.dataset.ready === 'true' && document.getElementById('topic-title').textContent === 'Other sample');
  }
  await documentLoad(() => page.goto(href(target))); await ready();
  const key = JSON.stringify(['theseus.topicPlace', instance_id, actor, target]);
  // Feed state lives in sessionStorage. Supply the same record the browser
  // would have kept after paging to the oldest root, before the reload runs.
  const place = { root: oldest, offset: 37 };
  await page.addInitScript(({ key, place, target }) => {
    if (new URLSearchParams(location.search).get('topic') !== target) return;
    sessionStorage.setItem(key, JSON.stringify(place));
    const trace = window.savedTrace = [];
    const frame = () => {
      const node = document.querySelector(`#messages > .reply-stack[data-stack="${place.root}"]`);
      const state = { top: node?.getBoundingClientRect().top, y: scrollY, editors: document.querySelectorAll('.card-reply-composer').length,
        padding: document.getElementById('messages')?.style.paddingBottom, active: document.activeElement?.id };
      if (JSON.stringify(trace.at(-1)?.state) !== JSON.stringify(state)) trace.push({ at: performance.now(), state });
      if (performance.now() < 10000) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, { key, place, target });
  await documentLoad(() => page.reload()); await ready();
  await page.locator(section(oldest)).waitFor();
  await assertDrafts();
  await delay(600 + latency * 2);
  report.saved = await page.locator(section(oldest)).evaluate(node => node.getBoundingClientRect().top);
  report.savedTrace = await page.evaluate(() => window.savedTrace);

  if (mode === 'opening') {
    const posted = await control({ method: 'agent_message', operation_id: 'opening-arrival', topic_id: target,
      sender: agent, member: true, whole_topic: true, post_args: { divergence_reason: 'Introduce an independent subject.' },
      body: 'A new dossier while the reader stays at the saved place.' });
    assert.equal(posted.status, 'committed', JSON.stringify(posted));
    const arrived = page.locator(section(posted.result.message_id)), offer = page.locator('.new-above');
    await arrived.waitFor();
    assert.ok(await arrived.evaluate(node => node.getBoundingClientRect().top < 0), 'the live dossier is above the viewport');
    await offer.waitFor({ timeout: 4000 });
    assert.equal(await offer.textContent(), 'New above · 1 ↑');
    const afterArrival = await page.locator(section(oldest)).evaluate(node => node.getBoundingClientRect().top);
    assert.ok(Math.abs(afterArrival - place.offset) <= 1, `saved viewport top after arrival was ${afterArrival}`);
    await offer.click();
    await page.waitForFunction(id => document.activeElement?.closest('[data-id]')?.dataset.id === id, posted.result.message_id);
    await offer.waitFor({ state: 'hidden' });
    report.arrival = { savedTop: afterArrival, offered: 1, focused: true };

    const rejected = traffic.length;
    await control({ method: 'read_fault', name: 'topic_opening', status: 200, count: 1,
      body: { instance_id, topic_id: spare, header: { topic: { id: target } } } });
    await documentLoad(() => page.goto(href(target))); await ready(); await assertDrafts();
    assert.ok(traffic.slice(rejected).some(row => row.query?.name === 'topic_dossiers' && row.query.args.topic_id === target));

    const moved = traffic.length;
    const linked = created[1].result.message_id;
    await documentLoad(() => page.goto(href(target) + '&message=' + linked));
    await ready();
    assert.equal(await page.locator('#topic-title').textContent(), 'Other sample');
    assert.ok(traffic.slice(moved).some(row => row.query?.name === 'source' && row.query.args.source_ref?.id === linked));
    assert.ok(traffic.slice(moved).every(row => row.query?.name !== 'topic_opening'));

    await documentLoad(() => page.goto(href(spare))); await ready(); await showRows();
    await delay(350 + latency * 4);
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    await page.route('**/api/build', async route => {
      entered.resolve();
      await release.promise;
      await route.fallback();
    }, { times: 1 });
    const documentId = randomUUID();
    await page.evaluate(id => { window.openingDocument = id; }, documentId);
    const superseded = traffic.length;
    try {
      await page.locator(row(target)).click();
      await entered.promise;
      await page.locator(row('t1')).click();
    } finally { release.resolve(); }
    await page.waitForFunction(() => document.body.dataset.ready === 'true' && new URL(location.href).searchParams.get('topic') === 't1');
    assert.equal(await page.evaluate(() => window.openingDocument), documentId);
    const navigation = traffic.slice(superseded);
    assert.ok(navigation.every(row => row.query?.name !== 'topic_dossiers' || row.query.args.topic_id !== target));
    report.superseded = { lastTopic: 't1', buildChecks: navigation.filter(row => row.path === '/api/build').length };

    const requests = [['topic_opening', scope], ['topic_opening', { topic_id: spare }], ['topic', scope]];
    report.parallel = await Promise.all(requests.map(async ([name, args]) => {
      const start = performance.now();
      const reply = await fetch(origin + '/api/view', { method: 'POST',
        headers: { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json', 'X-AIM-Read-Class': 'foreground' },
        body: JSON.stringify({ name, args }) });
      const body = await reply.json();
      assert.equal(reply.status, 200); assert.equal(body.error, undefined);
      return { name, ms: performance.now() - start, server: reply.headers.get('Server-Timing') };
    }));
  }
  report.pageErrors = faults;
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  if (mode === 'opening') assert.ok(Math.abs(report.saved - place.offset) <= 1, `saved viewport top was ${report.saved}`);
  assert.deepEqual(faults, []);
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  const ended = await exit;
  assert.equal(ended.code, 0, errors());
}

// Use the same gestures against each checkout's own compiled app and disposable server.
// node <path to this script> OUTPUT combined|separate [trial name pattern] [late-pins]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, mode = 'combined', pattern = '', schedule = 'normal'] = process.argv.slice(2);
assert.ok(out && ['combined', 'separate'].includes(mode));
assert.ok(['normal', 'late-pins'].includes(schedule));
const select = new RegExp(pattern);
await mkdir(out, { recursive: true });
const build = pencilBuild(['topic-opening.mjs', 'wheelhouse.mjs', 'topic-navigation.mjs']);
const engine = process.env.AIM_BROWSER ?? 'chromium';
assert.ok(['chromium', 'webkit'].includes(engine));
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--opaque-people-637', '--teardown-observations', join(out, 'cleanup.jsonl')]);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, mode, schedule, trials: [], failures: [] };
let browser;
try {
  const { origin, token, actor, agent, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const committed = reply => {
    assert.equal(reply.status, 'committed', JSON.stringify(reply.error));
    return reply.result;
  };
  const command = async (kind, target, args, expected = {}) => committed(await api.command({
    v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
    expected: { authority: { authority_id, authority_epoch }, ...expected },
  }));
  const seed = async fields => committed(await control({ ...fields, operation_id: crypto.randomUUID() }));
  await command('dossier_order.set', {}, { enabled: true }, { order_revision: 0 });
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  const topics = ['Station', 'Trail map', 'Visitor guide'].map((title, index) =>
    ({ id: 't-' + 'abc'[index].repeat(32), title, participants: [agent] }));
  const starts = (await control({ method: 'navigation_topics', topics })).map(committed);
  const [start, active, later] = topics;
  for (const topic of [active, later]) {
    const topic_id = topic.id, root = starts[topics.indexOf(topic)].message_id;
    const post = (body, post_args) => seed({ method: 'agent_message', sender: agent,
      topic_id, body, post_args, whole_topic: true, read: true });
    const text = topic === active ? 'Which route goes on the map?' : 'Which trail goes in the guide?';
    const { message_id: ask } = await post(text, { intent: 'ask', addressees: [actor], reply_to: root,
      reply_without_quote: 'Choose a route for the whole project.',
      ask_wait: { root_id: root, cover_revision: 0, questions: [
        { actor_id: actor, text, options: ['North', 'South'], default: 'North', reason: null }] } });
    if (topic === later) await command('ask.snooze', { message_id: ask }, { until_ms: Date.now() + 1800000 });
    // On the return visit, the saved place and expanded pin are in a different dossier.
    const { message_id: pin } = await post('Trailhead hours are posted at the gate.',
      { divergence_reason: 'A separate update on opening hours.' });
    await command('topic_pin.set', { topic_id, message_id: pin }, { kind: 'message', pinned: true });
    Object.assign(topic, { root, ask, pin });
  }
  await seed({ method: 'agent_outcome_pulse', sender: agent, revision: 0,
    args: { headline: 'Prepare the trails for visitors.', moves: [] } });
  browser = await driver.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  report.version = browser.version();

  for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
    for (const kind of ['agent', 'coming', 'question', 'cover', 'badge', 'title']) {
      const key = [width, look, kind].join('-');
      if (!select.test(key)) continue;
      const phone = width === 390, returning = look === 'paper';
      const { id, root, ask, pin } = kind === 'coming' ? later : active;
      const rail = kind === 'badge' || kind === 'title';
      const delayPins = schedule === 'late-pins';
      if (delayPins && (!rail || returning)) continue;
      const trial = { key, id, root, ask, reads: [], commands: [], errors: [] };
      report.trials.push(trial);
      const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, hasTouch: phone,
        isMobile: phone, colorScheme: returning ? 'light' : 'dark', reducedMotion: 'reduce' });
      page.setDefaultTimeout(5500);
      const press = button => phone ? button.tap() : button.click();
      let clicked = false;
      const panel = Promise.withResolvers();
      const pending = new Map();
      let lastRead = 0;
      const finished = request => { if (pending.delete(request)) lastRead = Date.now(); };
      page.on('requestfinished', finished);
      page.on('requestfailed', finished);
      page.on('pageerror', error => trial.errors.push(error.message));
      page.on('request', request => {
        if (!clicked) return;
        const url = new URL(request.url());
        if (url.origin !== origin) return;
        if (url.pathname === '/api/command') trial.commands.push(request.postDataJSON().kind);
        if (url.pathname !== '/api/view') return;
        const { name, args } = request.postDataJSON();
        // Exclude long polling and connection checks from page-read quiet.
        if (name !== 'changes' && name !== 'health_light') pending.set(request, name);
        const lane = request.headers()['x-aim-read-class'] ?? 'foreground';
        trial.reads.push({ name, lane, topic: args?.topic_id, message: args?.message_id });
      });
      try {
        await page.addInitScript(({ look, returning, instance_id, actor, id, pin }) => {
          localStorage.setItem('theseus-look', look);
          if (!returning) return;
          sessionStorage.setItem(JSON.stringify(['theseus.topicPlace', instance_id, actor, id]),
            JSON.stringify({ single: true, root: pin, id: pin, offset: -300, cardTop: 120 }));
          localStorage.setItem('aim-next-pin-open:' + JSON.stringify([instance_id, actor, id, 'message', pin]), 'open');
        }, { look, returning, instance_id, actor, id, pin });
        // Independently vary a late fresh pin strip and a returning expanded pin.
        // Neither response may be a prerequisite for the first highlight.
        if (returning || delayPins) await page.route(url => url.pathname === '/api/view', async route => {
          const { name, args } = route.request().postDataJSON();
          const held = delayPins ? name === 'topic_pins' : name === 'topic_messages' && args.message_ids?.includes(pin);
          if (clicked && held && args.topic_id === id &&
              route.request().headers()['x-aim-read-class'] === 'background') {
            trial.panelAt = Date.now();
            await panel.promise;
          }
          await route.continue();
        });
        await page.goto(origin + '/?' + (rail ? 'topic=' + start.id : kind === 'agent' ? 'team=w1' : 'workspace=w1'));
        await page.locator('body[data-ready=true]').waitFor();
        assert.equal(await page.locator('html').getAttribute('data-look'), look);
        report.served ??= await verifyPencilBuild(page, build);
        const close = page.getByRole('button', { name: 'Close For you', exact: true });
        if (await close.isVisible()) await press(close);
        let target;
        if (rail) {
          if (phone) await page.locator('#rail-open').tap();
          const toggle = page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]');
          if (await toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
          const link = page.locator('#outline a.nav-item[data-topic-id="' + id + '"]');
          const href = new URL(await link.getAttribute('data-href'), origin);
          assert.deepEqual(Object.fromEntries(href.searchParams), { topic: id, message: ask, land: 'waiting' });
          target = link.locator(kind === 'badge' ? '.rail-need[data-lands]' : '.topic-rail-title');
        } else if (kind === 'agent') target = page.locator('[data-agent-card-ask="' + ask + '"]')
          .getByRole('button', { name: 'Reply…', exact: true });
        else if (kind === 'coming') target = page.locator('#outcome-wheelhouse a.wh-upcoming-row[href*="' + ask + '"]');
        else {
          const row = page.locator('#outcome-wheelhouse .wh-wait[data-ask="' + ask + '"]');
          // The Wheelhouse title now opens the exact Ask. Saved cover links
          // still use the folded cover path, checked separately in the landing tests.
          target = kind === 'cover' ? row.locator('a.wh-ask:not([tabindex="-1"])') :
            row.getByRole('button', { name: /^(Reply|Other)…$/ });
          if (kind === 'cover') assert.deepEqual(Object.fromEntries(new URL(await target.getAttribute('href'), origin).searchParams),
            { topic: id, message: ask, land: 'ask' });
        }
        await target.waitFor();
        clicked = true;
        trial.clickAt = Date.now();
        await press(target);
        const landed = await page.waitForSelector('#messages .waiting-landing', { state: 'visible' });
        trial.landedAt = Date.now();
        const snapshot = () => landed.evaluate(node => {
          if (!node.isConnected) throw Error('The landed Ask was replaced');
          const stack = node.closest('.reply-stack'), box = node.getBoundingClientRect();
          const rect = element => {
            if (!element) return null;
            const { top, height, bottom } = element.getBoundingClientRect();
            return { top, height, bottom };
          };
          const cover = stack.querySelector(':scope > .dossier-cover');
          const layout = {
            scrollY: window.scrollY, maxScroll: document.scrollingElement.scrollHeight - innerHeight,
            stack: rect(stack), cover: rect(cover), wait: rect(cover?.querySelector('.cover-wait')),
            composer: rect(cover?.querySelector('.cover-ask')), pins: rect(document.getElementById('topic-pins')),
            pinSpace: rect(document.querySelector('.topic-pins-space')), header: rect(document.querySelector('#main > .topic-header-bar')),
            summary: rect(document.getElementById('feed-wheelhouse')), list: rect(document.getElementById('messages')),
          };
          const choices = [...stack.querySelectorAll('button[data-option]')].filter(button =>
            button.getClientRects().length && !button.disabled).map(button => button.dataset.option);
          return { layout, at: performance.now(), highlighted: node.classList.contains('waiting-landing'),
            message: node.dataset.questionSource ?? node.dataset.id, root: stack.dataset.dossier,
            card: node.matches('.message-card') ? node.dataset.id : null,
            fold: stack.dataset.fold, focused: document.activeElement === node, choices: [...new Set(choices)],
            visible: box.width > 0 && box.height > 0 && box.top < innerHeight && box.bottom > 0,
            top: box.top, bottom: box.bottom, reader: Boolean(document.querySelector('#reader[open]')) };
        });
        const highlightEnd = async () => {
          await landed.evaluate(async node => {
            const deadline = performance.now() + 5500;
            while (node.classList.contains('waiting-landing')) {
              if (!node.isConnected || performance.now() >= deadline) throw Error('The landed Ask did not finish highlighting');
              await new Promise(resolve => requestAnimationFrame(resolve));
            }
          });
          trial.highlightEnd = await snapshot();
        };
        trial.first = await snapshot();
        if (delayPins) {
          await page.screenshot({ path: join(out, key + '-first.png') });
          await highlightEnd();
          assert.ok(trial.panelAt, 'the pin strip read was still pending at highlight end');
        }
        const afterPanels = async () => {
          panel.resolve();
          if (returning) await page.locator('#topic-pins [data-pin-message="' + pin + '"]').waitFor();
          if (rail) await page.locator('#topic-pins .topic-pin:not([hidden])').first().waitFor();
          await page.waitForTimeout(200);
          trial.last = await snapshot();
          await page.screenshot({ path: join(out, key + '.png') });
          if (!rail) return;
          const deadline = Date.now() + 5500;
          while (pending.size || Date.now() - lastRead < 400) {
            assert.ok(Date.now() < deadline, 'page reads did not settle: ' + [...pending.values()].join(', '));
            await page.waitForTimeout(50);
          }
          trial.quiet = await snapshot();
          await page.screenshot({ path: join(out, key + '-quiet.png') });
        };
        // An ordinary visit can go quiet before the two-second highlight ends.
        await Promise.all([afterPanels(), rail && !delayPins && highlightEnd()]);
        const samples = rail ? [trial.first, trial.last, trial.highlightEnd, trial.quiet] : [trial.first, trial.last];
        for (const state of samples) {
          assert.equal(state.message, ask);
          assert.equal(state.root, root);
          assert.ok(state.visible && !state.reader);
          assert.equal(state.focused, !rail);
          if (rail) assert.equal(state.fold, 'folded');
          if (kind === 'cover') assert.equal(state.card, ask);
          if (kind !== 'coming') assert.deepEqual(state.choices, ['North', 'South']);
        }
        if (returning || delayPins) assert.ok(trial.panelAt, 'the intended background read ran');
        if (delayPins) {
          assert.equal(trial.first.layout.pins.height, 0, 'pin strip was initially absent');
          assert.equal(trial.highlightEnd.layout.pins.height, 0, 'the response stayed gated past the fade');
        }
        if (rail) {
          assert.ok(trial.first.highlighted && !trial.highlightEnd.highlighted);
          if (delayPins) assert.ok(!trial.quiet.highlighted);
          const before = trial.first.layout, after = trial.quiet.layout;
          assert.ok(after.pins.height > 0);
          trial.movement = trial.quiet.top - trial.first.top;
          trial.maxMovement = Math.max(...samples.map(sample => Math.abs(sample.top - trial.first.top)));
          const scroll = after.scrollY - before.scrollY;
          trial.changes = {
            scroll, listDocumentTop: after.list.top - before.list.top + scroll,
            insideStack: trial.movement - (after.stack.top - before.stack.top),
            coverHeight: (after.cover?.height ?? 0) - (before.cover?.height ?? 0),
            pinHeight: after.pins.height - before.pins.height,
          };
          console.log(key, 'first / fade / quiet (px)', [trial.first, trial.highlightEnd, trial.quiet].map(state => ({
            pins: state.layout.pins.height, cover: state.layout.cover?.height, scroll: state.layout.scrollY, top: state.top,
          })), trial.changes);
          if (mode === 'combined') assert.ok(trial.maxMovement <= 1, 'waiting target moved ' + trial.maxMovement + ' px');
        }
        assert.deepEqual(trial.errors, []);
        assert.ok(!trial.commands.some(name => /^(message.choose|ask.answer|stack.level)$/.test(name)));
        const reads = trial.reads.filter(read => read.lane !== 'background');
        const opening = trial.reads.filter(read => read.name === 'topic_opening');
        const legacy = ['topic_dossiers', 'memory_items', 'workspace'];
        const burst = reads.filter(read => legacy.includes(read.name)).map(read => read.name);
        if (mode === 'combined') {
          assert.equal(opening.length, 1);
          assert.equal(opening[0].lane, 'foreground');
          assert.equal(opening[0].topic, id);
          assert.equal(opening[0].message, ask);
          assert.deepEqual(burst, []);
        } else {
          assert.equal(opening.length, 0);
          assert.ok(legacy.every(name => burst.includes(name)), JSON.stringify(burst));
        }
        console.log(key, 'passed', opening.length, burst, trial.landedAt - trial.clickAt);
      } catch (error) {
        report.failures.push(key);
        trial.failure = error.stack;
        console.error(key, error.message.slice(0, 320));
        await page.screenshot({ path: join(out, key + '-failed.png') });
      } finally {
        panel.resolve();
        await page.close();
      }
    }
  }
  assert.ok(report.trials.length);
  assert.deepEqual(report.failures, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal(report.fixture.code, 0, errors());
}

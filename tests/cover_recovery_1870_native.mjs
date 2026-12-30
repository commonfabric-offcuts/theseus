// From each checkout: node /path/to/this/test OUTPUT control|held|verify WIDTH paper|black [action|note|late|retry].
// Delay real responses so each panel paints alone, in both orders. Keep one fixture open at a time.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const here = file => import(pathToFileURL(resolve(file)));
const { fixtureControl } = await here('tests/fixture_control.mjs');
const { Api } = await here('web/api.mjs');
const { pencilBuild, verifyPencilBuild } = await here('tests/pencil_browser_build.mjs');
const build = pencilBuild(['cover-actions.mjs', 'cover-schedule.mjs', 'dossier-cover.mjs', 'stack-look.css']);
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [out, mode, width, look, only] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME,
  args: ['--disable-background-networking', '--use-mock-keychain', '--password-store=basic'] });
const session = await browser.newBrowserCDPSession();

// Exercise a pinned source changing under an already mounted row. Use the
// served renderer and real buttons, but count requests locally instead of
// sending anything. The Feed measurements are complete before this probe.
async function staleSource(page, stack, run, press, shot) {
  await stack.evaluate(async section => {
    const entry = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
    const { drawCoverActions, finishCoverRecovery, runServices } = await import(new URL('cover-actions.mjs', entry).href);
    const host = section.querySelector('.cover-actions');
    const state = { ready: false, current: true, sends: 0 };
    const services = runServices({ writingReady: () => state.ready, canRun: () => true,
      binding: () => ({ instance_id: 'fixture', authority: { authority_id: 'fixture', authority_epoch: 1 } }) });
    services.send = async request => { if (request.kind === 'action.run') state.sends++; };
    const draw = () => drawCoverActions(document, host, { revision: 7, actions: [
      { id: 'soil', owner: 'fixture-notebook-agent', text: 'Check the soil', runs: [],
        schedule: { kind: 'every_hours', every_hours: 1, tz: 'UTC', next_ms: Date.now() + 3600000 } },
    ] }, { viewer: 'lee', topicId: 'garden', rootId: section.dataset.stack,
      nameOf: id => id, current: () => state.current }, services);
    draw();
    host.scrollIntoView({ block: 'center', behavior: 'instant' });
    const button = host.querySelector('.cover-action-run');
    window.coverProbe = phase => {
      if (phase === 'stale') {
        state.current = false;
        state.ready = true;
        finishCoverRecovery(section);
        button.click();
      }
      if (phase === 'restored') { state.current = true; draw(); }
      const clock = host.querySelector('.cover-action-schedule');
      const box = button.getBoundingClientRect();
      return { phase, sends: state.sends, disabled: button.disabled, clockDisabled: clock?.disabled,
        sameRun: host.contains(button), x: box.x, y: box.y, height: host.offsetHeight,
        entry: section.querySelector('.message-card[data-id]').getBoundingClientRect().top,
        composer: document.getElementById('inline-composer').getBoundingClientRect().top };
    };
  });
  const states = [];
  for (const phase of ['pending', 'stale', 'restored', 'sent']) {
    if (phase === 'sent') await press(run);
    states.push(await page.evaluate(phase => window.coverProbe(phase), phase));
    if (phase !== 'sent') await shot(phase);
  }
  return states;
}

async function exercise(width, look, kind) {
  const retry = kind === 'retry';
  const phone = width === 390, label = [width, look, kind].join('-');
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
    '--teardown-observations', join(out, label + '-cleanup.jsonl')]);
  const { control, exit, errors } = fixtureControl(fixture);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: 'dark', serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  let gates;
  const visits = [], faults = [];
  let source;
  page.on('pageerror', e => faults.push(e.message));
  const shot = phase => page.screenshot({ path: join(out, label + '-' + phase + '.png') });
  const release = () => { for (const gate of Object.values(gates ?? {})) gate.resolve(); gates = null; };
  try {
    const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
    const commit = async promise => {
      const receipt = await promise;
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      return receipt.result;
    };
    const command = (kind, target, args, expected = {}, operation_id = crypto.randomUUID()) => commit(api.command({
      v: 1, instance_id, operation_id, kind, target, args,
      expected: { ...expected, authority: { authority_id, authority_epoch } },
    }));
    const [home, other] = ['Town projects', 'Garden shifts'].map((title, i) =>
      ({ id: 't-' + String(i + 1).repeat(32), title, participants: [agent] }));
    // navigation_topics embeds a raw ID in the opening. Use ordinary prose
    // so a late id_links substitution cannot rewrap the older card.
    for (const { id: topic_id, title, participants } of [home, other]) {
      const draft_id = crypto.randomUUID(), submission_id = crypto.randomUUID(), send_operation_id = crypto.randomUUID();
      await command('draft.save', { draft_id }, {
        source_ref: { kind: 'new_topic', id: crypto.randomUUID(), workspace_id: 'w1' },
        topic_id, generation: crypto.randomUUID(), body: 'Plan the next garden shift.',
        opening: { workspace_id: 'w1', title, participants },
      }, { draft_revision: 0 });
      await command('submission.prepare', { topic_id }, { draft_id, submission_id, send_operation_id }, { draft_revision: 1 });
      await command('topic.create_and_send', { topic_id }, { submission_id }, {}, send_operation_id);
    }
    await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
    const post = async t => (await commit(control({ method: 'agent_message', operation_id: crypto.randomUUID(),
      topic_id: t.id, source: 'topic', sender: agent, read: true,
      body: 'Water the garden.',
      divergence_reason: 'A new shift.' }))).message_id;
    await post(home);
    const root = await post(other);
    let schedule;
    if (kind !== 'note') {
      const act = (kind, args) => commit(control({ method: 'stack_act', operation_id: crypto.randomUUID(),
        kind, sender: agent, message_id: root, args }));
      await act('stack.name', { name: 'Garden tasks' });
      const { cover_revision } = await act('stack.cover', { nature: 'Tracking',
        sections: { how: 'Check the soil each morning.' },
        actions: [{ id: 'soil', owner: agent, text: 'Check the soil' }] });
      schedule = () => command('action.schedule', { message_id: root }, { action_id: 'soil',
        schedule: { kind: 'every_hours', every_hours: 1, tz: 'UTC' } }, { cover_revision });
      if (kind === 'action' || retry) await schedule();
    }
    if (kind !== 'action' && !retry) {
      const at = new Date(Date.now() + 3600000).toISOString().slice(11, 13) + ':15';
      await command('wiki.create', { topic_id: other.id }, { name: 'Garden routes', keeper_id: agent,
        purpose: 'keeps', cadence: 'daily', schedule: { at, timezone: 'UTC', aim: 'start' } });
    }
    await page.addInitScript(({ look, actor, instance_id }) => {
      localStorage.setItem('theseus-look', look);
      sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance_id, actor]), JSON.stringify({ w1: true }));
    }, { look, actor, instance_id });
    const ready = t => page.locator('body[data-ready=true] #topic-title').filter({ hasText: t.title }).waitFor();
    const press = node => phone ? node.tap() : node.click();
    const visit = async t => {
      if (phone) await press(page.locator('#rail-open'));
      await press(page.locator('#outline a[data-topic-id="' + t.id + '"]:visible').first());
    };
    await page.goto(origin + '/?topic=' + home.id);
    await ready(home);
    await page.waitForLoadState('networkidle');
    await verifyPencilBuild(page, build);
    await page.route('**/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (gates?.[name] && (name === 'coming_up' ? args?.scope?.id === other.id : args?.topic_id === other.id)) {
        visits.at(-1).held.push(name);
        await gates[name].promise;
      }
      await route.continue().catch(() => {});
    });
    const sent = [];
    page.on('request', request => {
      if (request.url().endsWith('/api/command') && request.postDataJSON().kind.startsWith('action.'))
        sent.push(request.postDataJSON().kind);
    });
    const stack = page.locator('#messages > .reply-stack[data-stack="' + root + '"]');
    const chip = stack.locator('.cover-action-schedule'), run = stack.locator('.cover-action-run');
    const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    for (const order of ['writing first', 'summary first']) {
      if (visits.length) {
        await visit(home);
        await ready(home);
        await page.waitForLoadState('networkidle');
      }
      const result = { order, held: [] };
      visits.push(result);
      gates = { coming_up: Promise.withResolvers(), topic_pulse: Promise.withResolvers() };
      // Hold delivery of completed read-only transactions. The first opens
      // the journal entry, the second checks for other interrupted drafts.
      await page.evaluate(({ topic, root, retry }) => {
        // A normal Feed waits for the first journal attempt before starting
        // the summary. A failed open allows the summary to win before Retry.
        if (retry) {
          const open = IDBFactory.prototype.open;
          IDBFactory.prototype.open = function (...args) {
            if (args[0] !== 'aim-next-pending') return open.apply(this, args);
            IDBFactory.prototype.open = open;
            throw new DOMException('Journal unavailable for first open', 'UnknownError');
          };
        }
        const own = Promise.withResolvers(), scan = Promise.withResolvers();
        const get = IDBObjectStore.prototype.get, all = IDBIndex.prototype.getAll;
        const delay = (tx, gate) => {
          const original = tx.oncomplete;
          tx.oncomplete = e => gate.promise.then(() => original.call(tx, e));
        };
        IDBObjectStore.prototype.get = function (key) {
          const request = get.call(this, key);
          if (this.name === 'editors' && this.transaction.mode === 'readonly' && String(key).includes(topic)) {
            IDBObjectStore.prototype.get = get;
            delay(this.transaction, own);
          }
          return request;
        };
        IDBIndex.prototype.getAll = function (...args) {
          const request = all.apply(this, args);
          if (this.name === 'scopedActive' && args[0]?.lower?.[1]?.includes(topic)) {
            IDBIndex.prototype.getAll = all;
            delay(this.objectStore.transaction, scan);
          }
          return request;
        };
        window.resumeJournal = () => own.resolve();
        window.resumeScan = () => scan.resolve();
        const samples = window.samples = [];
        const top = n => n?.getBoundingClientRect().top;
        function record() {
          if (window.samples !== samples) return;
          requestAnimationFrame(record);
          const stack = document.querySelector('#messages > .reply-stack[data-stack="' + root + '"]');
          const entry = stack?.querySelector('.message-card[data-id="' + root + '"]');
          if (!entry?.offsetHeight || document.querySelector('.topic-preview')) return;
          const composer = document.querySelector('#inline-composer'), box = document.querySelector('#inline-writing-body');
          const controls = stack.querySelector('.cover-action-controls'), chip = controls?.querySelector('.cover-action-schedule');
          const frame = { stack: top(stack), entry: top(entry), composer: composer.offsetHeight ? top(composer) : null,
            field: box?.offsetHeight ? top(box) : null, controls: controls?.getBoundingClientRect().height ?? 0,
            chip: chip?.textContent, disabled: chip?.disabled, writing: document.querySelector('#messages').getAttribute('aria-busy'),
            save: box?.disabled ? 'disabled' : document.querySelector('#inline-save-state')?.dataset.save, scroll: scrollY,
            summary: document.querySelector('#feed-wheelhouse .wheelhouse')?.getBoundingClientRect().height ?? 0,
            upcoming: Boolean(document.querySelector('#feed-wheelhouse .wh-upcoming-row')) };
          if (JSON.stringify(frame) !== JSON.stringify(samples.at(-1))) samples.push(frame);
        }
        requestAnimationFrame(record);
      }, { topic: other.id, root, retry });
      await visit(other);
      await page.waitForFunction(() => window.samples.length > 0);
      await frames();
      if (retry) await page.locator('#inline-retry:visible').waitFor();
      else assert.equal(await page.locator('#messages').getAttribute('aria-busy'), 'true');
      if (kind === 'note') assert.equal(await run.count(), 0);
      else if (mode === 'verify') {
        assert.ok(await chip.isDisabled() && await run.isDisabled());
        assert.equal(await chip.evaluate(el => el.classList.contains('has-schedule')), kind === 'action' || retry || visits.length > 1);
        for (const button of [chip, run]) assert.ok(await button.evaluate(el => {
          const before = document.activeElement;
          el.focus();
          el.click();
          return document.activeElement === before;
        }));
      }
      if (visits.length === 1) await shot('held');
      await page.evaluate(() => window.resumeJournal());
      await ready(other);
      await page.locator('#inline-writing-body:visible').waitFor();
      await frames();
      const check = async () => {
        if (retry) {
          if (mode === 'verify') assert.ok(await chip.isDisabled() && await run.isDisabled());
          await page.locator('#inline-retry').evaluate(button => button.click());
          await page.locator('#inline-writing-body:enabled').waitFor();
        }
        if (mode === 'verify' && kind !== 'note') assert.ok(await chip.isEnabled() && await run.isEnabled());
        await page.evaluate(() => window.resumeScan());
        await page.waitForFunction(() => document.querySelector('#inline-save-state').dataset.save === 'saved');
      };
      if (order === 'writing first') await check();
      await frames();
      if (visits.length === 1) await shot('writing');
      gates.topic_pulse.resolve();
      await page.locator('#feed-wheelhouse .wh-upcoming[hidden]').waitFor({ state: 'attached' });
      await frames();
      gates.coming_up.resolve();
      await page.locator('#feed-wheelhouse .wh-upcoming-row').first().waitFor();
      if (order === 'summary first') {
        await frames();
        await check();
      }
      await frames();
      release();
      await page.waitForLoadState('networkidle');
      assert.ok(result.held.includes('coming_up') && result.held.includes('topic_pulse'));
      if (kind === 'late' && visits.length === 1) {
        await schedule();
        await chip.filter({ hasText: 'Every 1 h' }).waitFor({ timeout: 20000 });
        await frames();
      }
      result.frames = await page.evaluate(() => { const r = window.samples; window.samples = null; return r; });
      const spread = values => Math.max(...values) - Math.min(...values);
      // Release 1215 also moves the whole stack for the surrounding panels.
      // Compare absolute positions before the summary and offsets throughout.
      result.delta = {};
      for (const key of ['entry', 'composer', 'field']) {
        const present = result.frames.filter(f => Number.isFinite(f[key]));
        const before = present.filter(f => !f.summary);
        assert.ok(before.length && present.at(-1).upcoming);
        result.delta[key] = { beforeSummary: spread(before.map(f => f[key])),
          withinStack: spread(present.map(f => f[key] - f.stack)), total: spread(present.map(f => f[key])) };
      }
      console.log(label, order, result.delta);
      if (mode === 'verify') {
        assert.equal(result.frames[0].disabled, kind === 'note' ? undefined : true);
        assert.equal(spread(result.frames.map(f => f.controls)), 0);
        // The 1215 checking label can wrap inside the composer (1841).
        // Report the field separately and compare like-for-like save states.
        for (const state of new Set(result.frames.map(f => f.save))) {
          const same = result.frames.filter(f => f.save === state && f.field != null);
          if (same.length) assert.equal(spread(same.map(f => f.field - f.stack)), 0);
        }
        for (const d of [result.delta.entry, result.delta.composer]) {
          assert.equal(d.beforeSummary, 0);
          assert.equal(d.withinStack, 0);
        }
      }
      if (visits.length === 1) await shot('settled');
    }
    if (kind !== 'note') {
      await press(chip);
      const picker = page.locator('dialog.cover-schedule-picker[open]');
      await picker.waitFor();
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'detached' });
      assert.ok(await chip.evaluate(el => document.activeElement === el));
    }
    if (kind === 'action' && mode !== 'control') {
      source = await staleSource(page, stack, run, press, shot);
      assert.deepEqual(source.map(s => s.sends), [0, 0, 0, 1]);
      assert.ok(source.every(s => s.sameRun));
      if (mode === 'verify') {
        for (const key of ['disabled', 'clockDisabled']) assert.deepEqual(source.slice(0, 3).map(s => s[key]), [true, true, false]);
        for (const key of ['x', 'y', 'height', 'entry', 'composer']) assert.equal(new Set(source.slice(0, 3).map(s => s[key])).size, 1, key);
      }
    }
    assert.deepEqual(sent, []);
    assert.deepEqual(faults, []);
  } catch (error) {
    console.error(label, faults, visits.at(-1)?.held);
    if (visits.length) visits.at(-1).last = await page.evaluate(() => window.samples);
    await shot('error').catch(() => {});
    throw error;
  } finally {
    release();
    await writeFile(join(out, label + '.json'), JSON.stringify({ visits, faults, source }, null, 2));
    await page.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}

try {
  for (const kind of only ? [only] : ['action', 'note', 'late']) await exercise(Number(width), look, kind);
} finally {
  await session.send('Browser.close').catch(() => {});
  if (browser.isConnected()) await new Promise(done => browser.once('disconnected', done));
}

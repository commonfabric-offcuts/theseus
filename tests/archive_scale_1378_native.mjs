import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', ...flags] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [], errors = [];
let browser, page;
try {
  const { origin, actor, agent, instance_id, token } = await control({ method: 'ready' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch } } = await (await fetch(origin + '/api/bootstrap', { headers })).json();
  // Enable before navigation. Rendering all dossiers first can read the
  // grouped notices before this test has a chance to advance to them.
  const { steady_dossier_order: preference } = await control({ method: 'agent_view', actor, name: 'capabilities', args: {} });
  const enabled = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: randomUUID(), kind: 'dossier_order.set', target: {},
    expected: { authority: { authority_id, authority_epoch }, order_revision: preference.revision }, args: { enabled: true },
  }) })).json();
  assert.equal(enabled.status, 'committed', JSON.stringify(enabled));
  const topic = 'archive-scale';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail plans', participants: [agent] }] });
  await control({ method: 'archive_history', topic_id: topic });
  const ask = async body => {
    const post = await control({ method: 'agent_message', topic_id: topic, operation_id: randomUUID(),
      sender: agent, whole_topic: true, body, read: true, post_args: {
        divergence_reason: 'Separate trail in this fixture.', intent: 'ask', addressees: [actor],
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: body,
          options: ['Open', 'Stay closed'], default: 'Stay closed', reason: null }] },
      } });
    assert.equal(post.status, 'committed', JSON.stringify(post));
    return post.result.message_id;
  };
  const next = await ask('Is the west trail ready?'), root = await ask('Is the north trail ready?');
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
  page.setDefaultTimeout(25000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ root, next }) => {
    const fetch = window.fetch, animate = Element.prototype.animate;
    let run, started, held, flying = false;
    const elapsed = () => Math.round(performance.now() - started);
    const record = (name, element) => {
      if (!flying || !element.closest('#messages')) return;
      run.layout[name] = (run.layout[name] || 0) + 1;
      run.traces[name] ??= new Error().stack.split('\n').slice(1, 12);
    };
    for (const method of ['getBoundingClientRect', 'getClientRects']) {
      const original = Element.prototype[method];
      Element.prototype[method] = function(...args) { record(method, this); return original.apply(this, args); };
    }
    for (const [proto, names] of [[HTMLElement.prototype, ['offsetHeight', 'offsetWidth']],
      [Element.prototype, ['scrollHeight', 'clientHeight', 'scrollWidth', 'clientWidth', 'scrollTop', 'scrollLeft']]]) {
      for (const key of names) {
        const prop = Object.getOwnPropertyDescriptor(proto, key);
        if (prop?.get) Object.defineProperty(proto, key, { ...prop, get() {
          record(key, this);
          return prop.get.call(this);
        } });
      }
    }
    window.fetch = async function(input, init) {
      if (!run || typeof init?.body !== 'string' || !/\/api\/(view|command)$/.test(input)) return fetch.call(this, input, init);
      const req = JSON.parse(init.body);
      if (req.name?.includes('open_dossiers')) run.dock.push(elapsed());
      if (req.kind !== 'stack.aside' || req.args.through == null) return fetch.call(this, input, init);
      run.sent = elapsed();
      if (run.scenario !== 'normal') await new Promise(resolve => { held = resolve; });
      if (run.scenario === 'refused') {
        req.expected.aside_revision++;
        init = { ...init, body: JSON.stringify(req) };
      }
      const response = await fetch.call(this, input, init);
      // Give the live act a chance to reach the page before fetch resolves.
      if (run.scenario === 'delayed') await new Promise(resolve => setTimeout(resolve, 350));
      run.receipt = elapsed();
      return response;
    };
    Element.prototype.animate = function(frames, options) {
      const motion = animate.call(this, frames, options);
      if (window.holdCopy && this.classList.contains('shelf-ghost') && options.duration === 440) {
        window.holdCopy = false;
        motion.pause();
      }
      if (run && this.classList.contains('shelf-ghost') && options.duration === 440) {
        run.start = elapsed();
        queueMicrotask(() => { flying = true; });
        motion.finished.then(() => { flying = false; run.end = elapsed(); });
      }
      return motion;
    };
    window.prepare = scenario => {
      const row = document.querySelector('#things button[data-open-dossier="' + root + '"]').parentElement;
      const source = document.querySelector('#messages [data-center-dossier][data-dossier="' + root + '"]');
      const observer = new MutationObserver(() => {
        if (!run) return;
        if (!row.isConnected || row.hidden) run.gone ??= elapsed();
        if (!source.isConnected || !source.hasAttribute('data-center-dossier')) run.clear ??= elapsed();
        if (document.querySelector('#messages [data-center-dossier][data-dossier="' + next + '"]')) run.next ??= elapsed();
        if (document.querySelector('.shelf-dossier[data-id="' + root + '"]')) run.shelf ??= elapsed();
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'data-center-dossier'] });
      window.addEventListener('click', () => {
        started = performance.now();
        run = { scenario, dock: [], layout: {}, traces: {} };
      }, { once: true, capture: true });
      window.finish = () => { observer.disconnect(); const result = run; run = null; return result; };
      window.release = () => held();
      window.progress = () => run;
    };
  }, { root, next });
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  const center = id => page.locator('#messages [data-center-dossier][data-dossier="' + id + '"]:visible');
  const dock = page.locator('#things button[data-open-dossier="' + root + '"]');
  const replica = page.locator('.shelf-dossier[data-id="' + root + '"]');
  const notice = page.locator('.kept-dossier-toast:visible').filter({ hasText: /Archived/ });
  const count = n => page.locator('#things [aria-label="Dossiers, ' + n + ' dossiers"]').first().waitFor({ state: 'attached' });
  const restored = async () => {
    await center(root).waitFor();
    await dock.waitFor();
    await replica.waitFor({ state: 'detached' });
    assert.equal(await dock.count(), 1);
    await count(657);
    await page.locator('#things button[data-open-dossier]').nth(656).waitFor({ state: 'attached' });
    assert.equal(await page.locator('#things button[data-open-dossier]').count(), 657);
  };
  const aside = r => r.url().endsWith('/api/command') && r.request().postDataJSON()?.kind === 'stack.aside';
  for (const scenario of ['normal', 'delayed', 'refused']) {
    await restored();
    await page.locator('#messages > [data-prepared-dossier]').waitFor({ state: 'attached' });
    const original = center(root);
    await original.hover();
    const button = original.locator('.stack-tools [data-tool=archive]');
    await button.hover();
    await page.waitForTimeout(550);
    await page.evaluate(s => window.prepare(s), scenario);
    const response = page.waitForResponse(aside);
    response.catch(() => {});
    await button.click();
    await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
    assert.ok(await page.evaluate(() => window.progress()?.end != null));
    if (scenario !== 'normal') {
      await center(next).waitFor();
      await dock.waitFor({ state: 'hidden' });
      assert.equal(await replica.count(), 1);
      assert.equal(await notice.count(), 0);
      await page.evaluate(() => window.release());
    }
    const saved = await (await response).json();
    assert.equal(saved.status, scenario === 'refused' ? 'rejected' : 'committed');
    if (scenario === 'refused') await restored();
    else {
      await center(next).waitFor();
      await dock.waitFor({ state: 'hidden' });
      await notice.waitFor();
      await count(656);
      assert.equal(await replica.count(), 1);
    }
    // Include live commit echoes and the next reading notification.
    await page.waitForTimeout(1800);
    const result = await page.evaluate(() => window.finish());
    results.push(result);
    const { traces, dock: reads, ...summary } = result;
    console.log(summary, 'Dock reads', reads.length, 'through landing', reads.filter(t => t < result.end).length);
    assert.ok([result.start, result.gone, result.next, result.shelf, result.clear, result.end, result.receipt].every(Number.isFinite));
    if (scenario !== 'refused') {
      // Undo restores its row optimistically. Let its authoritative pass
      // finish before measuring a new Archive on the same list.
      const undoPage = async response => {
        if (!response.url().endsWith('/api/view') || response.request().postDataJSON()?.name !== 'topic_open_dossiers') return false;
        const answer = await response.json();
        return answer.next_cursor === null && (answer.counts?.open_dossiers ?? answer.counts?.open) === 657;
      };
      const [undo] = await Promise.all([page.waitForResponse(aside), page.waitForResponse(undoPage),
        notice.getByRole('button', { name: /Undo/ }).click()]);
      assert.equal((await undo.json()).status, 'committed');
      await restored();
    }
  }
  // The Undo notice can wait for landing, but the shortcut must work as
  // soon as Core has saved Archive. Hold just the outgoing animation.
  await page.evaluate(() => { window.holdCopy = true; });
  await center(root).locator('.message-card:visible').first().focus();
  const [archived] = await Promise.all([page.waitForResponse(aside), page.keyboard.press('Control+Meta+ArrowRight')]);
  assert.equal((await archived.json()).status, 'committed');
  await center(next).waitFor();
  await page.locator('.shelf-ghost').waitFor({ state: 'attached' });
  // Moving a cover under a stationary pointer can trigger a hover in WebKit.
  // Reproduce that move explicitly while the copy is still in flight.
  const pointAtCover = async id => {
    await center(id).locator('.cover-stands').first().hover({ position: { x: 26, y: 10 } });
    return page.evaluate(() => CSS.highlights.has('cover-lit-passage'));
  };
  const litDuringFlight = await pointAtCover(next);
  await center(next).locator('.message-card:visible').first().focus();
  const [undone] = await Promise.all([page.waitForResponse(aside), page.keyboard.press('Meta+z')]);
  const undo = await undone.json();
  assert.equal(undo.status, 'committed');
  assert.equal(undo.result.message_id, root);
  assert.equal(undo.result.through, null);
  await page.locator('.shelf-ghost').waitFor({ state: 'detached' });
  await restored();
  assert.equal(await notice.count(), 0);
  await page.mouse.move(0, 0);
  assert.equal(await pointAtCover(root), true);
  if (!flags.includes('--measure')) assert.equal(litDuringFlight, false);
  console.log('Keyboard Undo cancelled the outgoing copy and restored the original dossier.');
  assert.deepEqual(errors, []);
  if (!flags.includes('--measure')) for (const result of results) {
    assert.deepEqual(result.layout, {});
    assert.equal(result.dock.filter(t => t < result.end).length, 0);
    if (result.scenario !== 'refused') assert.equal(result.dock.length, 0);
    assert.ok(result.gone < 200 && result.next < 250);
    assert.ok(result.scenario === 'normal' || result.receipt > result.end);
  }
} catch (error) {
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  console.error(await page?.evaluate(() => window.progress?.()).catch(() => null), errors);
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version: browser?.version(), results, errors }, null, 2));
}

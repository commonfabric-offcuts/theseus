// Run from either checkout. Only the disposable fixture supplies data or receives commands.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [out, w = '1280', look = 'paper', ...only] = process.argv.slice(2);
const width = Number(w), phone = width === 390;
assert.ok(out && [390, 1280].includes(width) && ['paper', 'black'].includes(look));
await mkdir(out, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const report = { width, look, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  cases: [], errors: [], writes: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(fixture);
const must = result => {
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return result.result;
};
let browser, page;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const command = (kind, target, args, expected) => api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind, target, args, expected: { authority: { authority_id, authority_epoch }, ...expected } }).then(must);
  await command('dossier_order.set', {}, { enabled: true }, { order_revision: 0 });
  for (const file of ['app.mjs', 'single-dossier.mjs', 'reply-stacks.mjs', 'stack-look.css', 'one-dossier-workflow.css', 'outline-dossiers.mjs']) {
    const served = await fetch(new URL('/' + file, origin));
    assert.ok(served.ok, file);
    assert.ok(Buffer.from(await served.arrayBuffer()).equals(await readFile('web/' + file)), file);
  }
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME,
    args: ['--disable-background-networking', '--use-mock-keychain', '--password-store=basic'] });
  report.browser = browser.version();
  for (const scenario of ['plain', 'manual', 'answered', 'reply', 'active', 'close-all', 'refusal']) {
    if (only.length && !only.includes(scenario)) continue;
    const topic_id = 'garden-' + scenario, title = 'Garden ' + scenario;
    const row = { scenario, checks: [] };
    report.cases.push(row);
    const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic_id, title, participants: [agent] }] });
    const seedMessage = must(created);
    const setup = request => control({ operation_id: crypto.randomUUID(), sender: actor, topic_id, ...request }).then(must);
    const act = (kind, message_id, args) => setup({ method: 'stack_act', kind, message_id, args });
    const close = item => act('stack.aside', item.id, { through: item.through, ...(scenario === 'manual' && { done: true }) });
    await close({ id: seedMessage.message_id, through: seedMessage.seq });
    async function seed(name, body, question = false, reply = false) {
      const sent = await setup({ method: 'agent_message', read: true, body, ...(question
        ? { sender: agent, whole_topic: true, post_args: { intent: 'ask', addressees: [actor], go_ahead: false,
          divergence_reason: 'Separate garden decision.', ask_wait: { root_id: null, cover_revision: 0,
            questions: [{ actor_id: actor, text: body, options: ['Ready · Mark done', 'Keep working'],
              default: 'Ready · Mark done', reason: null, closes: 0 }] } } }
        : { source: 'topic', divergence_reason: 'Separate garden plan.' }) });
      const id = sent.message_id;
      await act('stack.name', id, { name });
      const last = reply ? await setup({ method: 'agent_message', reply_to: id, read: true,
        body: 'Bring the blue marker.', reply_without_quote: 'Applies to the whole plan.' }) : sent;
      await act('message.star', last.message_id, { starred: true });
      return { id, name, body, through: last.seq, star: last.message_id };
    }
    const first = await seed('Orchard', 'Pick the plums on Friday.');
    const middle = await seed('Greenhouse', ['answered', 'active'].includes(scenario)
      ? 'Are the spring seedlings ready?' : 'Plant the spring seedlings.', ['answered', 'active'].includes(scenario), scenario === 'reply');
    const last = await seed('Meadow', 'Collect wildflower seeds.');
    if (scenario === 'answered') await command('message.choose', { message_id: middle.id }, { ordinal: 0 }, { message_revision: 1 });
    else if (scenario !== 'active') await close(middle);
    if (scenario === 'close-all') { await close(first); await close(last); }
    const state = async () => {
      const data = await control({ method: 'agent_view', actor, name: 'topic_messages',
        args: { topic_id, dossier_id: middle.id, limit: 30, exchange_layout: true } });
      const { below, starred, aside_done, aside_revision, trashed } = data.items.find(item => item.id === middle.id).stack_position;
      return { below, starred, aside_done, aside_revision, trashed };
    };
    row.before = await state();
    assert.equal(row.before.below, scenario !== 'active');
    assert.ok(row.before.starred.includes(middle.star));
    if (scenario === 'answered') assert.equal(row.before.aside_done.ask_id, middle.id);
    const press = el => phone ? el.tap() : el.click();
    const center = item => page.locator('#messages [data-center-dossier][data-dossier="' + item.id + '"]:visible');
    const outline = item => page.locator('#outline .ol-dossier[data-dossier-id="' + item.id + '"]');
    const unavailable = () => page.locator('#messages .one-dossier-unavailable[role=status]');
    const shot = phase => page.screenshot({ path: join(out, scenario + '-' + phase + '.png'), animations: 'disabled' });
    const settled = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    async function visit(url, saved = null, deny = null) {
      await page?.close();
      page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
        isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
      page.setDefaultTimeout(6500);
      page.on('pageerror', error => report.errors.push(error.stack));
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/command') return;
        const { kind } = request.postDataJSON();
        if (['stack.aside', 'stack.trash', 'message.star', 'message.choose'].includes(kind)) report.writes.push(kind);
      });
      await page.addInitScript(({ key, saved, look }) => {
        localStorage.setItem('theseus-look', look);
        if (saved) sessionStorage.setItem(key, JSON.stringify({ root: saved, id: saved, single: true, offset: 100, cardTop: 160 }));
      }, { key: JSON.stringify(['theseus.topicPlace', instance_id, actor, topic_id]), saved, look });
      if (deny) await page.route('**/api/view', route => {
        const { name, args } = route.request().postDataJSON();
        const linked = name === 'topic_opening' && args.message_id === middle.id;
        const source = name === 'source' && args.source_ref?.id === middle.id;
        if (!linked && !source) return route.fallback();
        return route.fulfill({ json: { instance_id, error: { code: deny, message: 'Fixture stale link', retryable: false } } });
      });
      await page.goto(url);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    }
    async function click(item) {
      row.phase = 'outline ' + item.name;
      if (phone && !await page.locator('#rail.open').count()) await press(page.locator('#rail-open'));
      const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await press(disclosure);
      const link = outline(item);
      await link.waitFor();
      if (item === middle) row.href = await link.getAttribute('data-href');
      await press(link.locator('.ol-dossier-words'));
    }
    async function verify(item, phase) {
      row.phase = phase;
      const section = center(item);
      await section.waitFor();
      await section.locator('.stack-head').filter({ hasText: item.name }).first().waitFor();
      await section.getByText(item.body, { exact: false }).filter({ visible: true }).first().waitFor();
      await page.locator('#inline-center-dossier-reply [aria-label="Reply in ' + item.name + '"]').waitFor({ state: 'attached' });
      await settled();
      assert.equal(await page.locator('#messages [data-center-dossier]:visible').count(), 1);
      assert.equal(await unavailable().count(), 0);
      const closed = item === middle ? row.before.below : scenario === 'close-all';
      const label = section.locator('.stack-tab-details .stack-closed');
      assert.equal(await label.count(), Number(closed));
      if (closed) {
        assert.equal(await label.innerText(), 'closed');
        assert.ok(await label.evaluate(el => {
          const rect = el.getBoundingClientRect(), tab = el.parentElement.getBoundingClientRect();
          return rect.width > 0 && el.scrollWidth <= el.clientWidth &&
            rect.left >= tab.left - 1 && rect.right <= tab.right + 1;
        }), 'closed label fits the visible tab');
      }
      const rail = page.locator('[data-open-dossier="' + item.id + '"]');
      if (!phone && !(item === middle && scenario === 'answered')) await rail.first().waitFor({ state: 'attached' });
      if (await rail.count()) {
        if (item === middle && row.before.below) assert.match(await rail.first().getAttribute('aria-label'), /closed|not in the feed/i);
        await page.locator('[data-open-dossier="' + item.id + '"][aria-current=true]').first().waitFor({ state: 'attached' });
      }
      assert.deepEqual(await page.locator('[data-open-dossier][aria-current=true]').evaluateAll(
        (els, id) => els.map(el => el.dataset.openDossier).filter(root => root !== id), item.id), []);
      if (item === middle) assert.deepEqual(await state(), row.before);
      if (scenario === 'reply' && item === middle)
        await page.waitForFunction(id => document.activeElement?.dataset.id === id, middle.star);
      row.checks.push(phase);
    }
    const address = origin + '/?topic=' + topic_id;
    await visit(address);
    if (scenario === 'close-all') {
      await page.locator('.one-dossier-caught-up').waitFor({ state: 'attached' });
      assert.equal(await page.locator('#messages [data-center-dossier]:visible').count(), 0);
      await click(middle);
      await verify(middle, 'empty after closing all');
      await shot('closed');
    } else if (scenario !== 'refusal') {
      if (scenario !== 'active') {
        await page.locator('.one-dossier-caught-up').waitFor({ state: 'attached' });
        assert.equal(await page.locator('#messages [data-center-dossier]:visible').count(), 0);
        await click(middle);
        await verify(middle, 'empty with open neighbors');
      }
      for (const neighbor of [first, last]) {
        await click(neighbor);
        await verify(neighbor, neighbor.name);
        await click(middle);
        await verify(middle, 'from ' + neighbor.name);
      }
      await shot('center');
      if (scenario === 'reply') {
        await press(center(middle).locator('.stack-head .stack-star[aria-label="Go to starred message"]').first());
        await page.waitForFunction(id => document.activeElement?.dataset.id === id, middle.star);
        row.checks.push('focused starred reply');
        await visit(origin + '/?topic=t1');
        await click(middle);
        await verify(middle, 'closed reply from another topic');
      }
      if (['plain', 'manual', 'answered'].includes(scenario)) {
        const direct = new URL(row.href, origin);
        assert.equal(direct.searchParams.get('land'), 'dossier');
        await visit(direct.href);
        await verify(middle, 'address in fresh tab');
        // Opening a link normally consumes its address. Reload the explicit address separately.
        await page.evaluate(url => history.replaceState(history.state, '', url), direct.href);
        await page.reload();
        await verify(middle, 'reloaded address');
        await visit(address, middle.id);
        await page.locator('#messages [data-center-dossier]:visible,.one-dossier-caught-up').first().waitFor({ state: 'attached' });
        assert.equal(await center(middle).count(), 0);
        row.checks.push('unaddressed restoration skips closed star');
        await click(middle);
        await verify(middle, 'explicit after restoration');
      }
    }
    if (scenario === 'refusal') {
      const path = '**/api/view';
      const intercept = async (code, delay) => {
        let entered, resume, finished, failure;
        const started = new Promise(resolve => { entered = resolve; });
        const held = new Promise(resolve => { resume = resolve; });
        const done = new Promise(resolve => { finished = resolve; });
        let used = false;
        const handler = async route => {
          const { name, args } = route.request().postDataJSON();
          if (used || name !== 'topic_messages' || args.dossier_id !== middle.id) return route.fallback();
          used = true;
          try {
            // Let a real Trash receipt overtake a still-clickable outline row.
            if (code === 'trash') await act('stack.trash', middle.id, { trashed: true });
            const response = await route.fetch();
            entered();
            if (delay) await held;
            if (code && code !== 'trash') await route.fulfill({ json: { instance_id,
              error: { code, message: 'Unavailable in fixture', retryable: false } } });
            else await route.fulfill({ response });
          } catch (error) {
            failure = error;
            entered();
            await route.abort().catch(() => {});
          } finally { finished(); }
        };
        await page.route(path, handler);
        await click(middle);
        let timeout;
        try {
          await Promise.race([started, new Promise((_, reject) => {
            timeout = setTimeout(() => reject(Error('No dossier read for ' + code)), 6500);
          })]);
        } finally { clearTimeout(timeout); }
        if (delay) {
          await click(last);
          await verify(last, 'new click before ' + (code || 'success'));
          resume();
        }
        await done;
        if (failure) throw failure;
        await page.unroute(path, handler);
        await settled();
      };
      const checkRefusal = async code => {
        await click(first);
        await verify(first, 'before ' + code);
        await intercept(code, false);
        await unavailable().waitFor();
        assert.match(await unavailable().textContent(), /no longer available/);
        assert.equal(await page.locator('#messages [data-center-dossier]:visible').count(), 0);
        assert.equal(await page.locator('#inline-center-dossier-reply [aria-label="Reply in Orchard"]:visible').count(), 0);
        await shot(code);
        row.checks.push('cleared on ' + code);
      };
      await checkRefusal('FORBIDDEN');
      await checkRefusal('NOT_FOUND');
      for (const code of ['NOT_FOUND', 'FORBIDDEN', null]) {
        await click(first);
        await verify(first, 'before slow ' + (code || 'success'));
        await intercept(code, true);
        await verify(last, 'new click survives ' + (code || 'success'));
      }
      for (const code of ['NOT_FOUND', 'FORBIDDEN']) {
        await visit(new URL(row.href, origin).href, first.id, code);
        await unavailable().waitFor();
        assert.equal(await page.locator('#messages [data-center-dossier]:visible').count(), 0);
        await click(last);
        await verify(last, 'fresh tab recovers after ' + code);
      }
      await visit(address);
      assert.deepEqual(await state(), row.before);
      await checkRefusal('trash');
    }
    row.after = await state();
    if (scenario === 'refusal') assert.equal(row.after.trashed, true);
    else assert.deepEqual(row.after, row.before);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.writes, []);
    console.log(scenario, row.checks.length, 'checks passed');
    await page.close();
    page = null;
  }
  assert.ok(report.cases.length);
} catch (error) {
  report.failure = error.stack;
  report.text = await page?.locator('body').innerText().catch(() => '');
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  report.browserClosed = !browser?.isConnected();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null });
  assert.ok(report.browserClosed);
}

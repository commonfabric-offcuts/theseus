// Run from either checkout. Only the disposable fixture supplies data or receives commands.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [out, w = '1280', look = 'paper', mode] = process.argv.slice(2);
const width = Number(w), phone = width === 390;
assert.ok(out && [390, 1280].includes(width) && ['paper', 'black'].includes(look));
await mkdir(out, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const report = { width, look, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  cases: [], errors: [], writes: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person',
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
  report.served = {};
  for (const file of ['app.mjs', 'app-session.mjs', 'single-dossier.mjs', 'stack-feed.mjs', 'person-pages.mjs', 'reader.mjs', 'stack-order.mjs', 'reader-dense.css']) {
    const served = await fetch(new URL('/' + file, origin));
    assert.ok(served.ok, file);
    const expected = execFileSync('git', ['rev-parse', report.head + ':web/' + file], { encoding: 'utf8' }).trim();
    const input = Buffer.from(await served.arrayBuffer());
    report.served[file] = execFileSync('git', ['hash-object', '--stdin'], { input, encoding: 'utf8' }).trim();
    assert.equal(report.served[file], expected, file);
  }
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME,
    args: ['--disable-background-networking', '--use-mock-keychain', '--password-store=basic'] });
  report.browser = browser.version();

  const other = 'fixture-other-person';
  for (const scenario of ['plain', 'answered']) {
    const ask = scenario === 'answered', topic_id = 'garden-' + scenario;
    const name = ask ? 'Greenhouse' : 'Garden shed', term = ask ? 'sunflowers' : 'marigolds';
    const body = ask ? 'Are the spring seedlings ready?' : 'Plant the spring seedlings.';
    const row = { scenario, checks: [], visits: [] };
    let inspecting;
    report.cases.push(row);
    const [created] = await control({ method: 'navigation_topics', topics: [
      { id: topic_id, title: 'Garden ' + scenario, participants: [agent, other] }] });
    const neighbor = { id: must(created).message_id };
    const setup = request => control({ operation_id: crypto.randomUUID(), sender: actor, topic_id, ...request }).then(must);
    const act = (kind, message_id, args) => setup({ method: 'stack_act', kind, message_id, args });
    const root = await setup({ method: 'agent_message', read: true, body, ...(ask
      ? { sender: agent, whole_topic: true, post_args: { intent: 'ask', addressees: [actor], go_ahead: false,
        divergence_reason: 'Separate garden decision.', ask_wait: { root_id: null, cover_revision: 0,
          questions: [{ actor_id: actor, text: body, options: ['Yes · Mark done', 'Keep working'],
            default: 'Yes · Mark done', reason: null, closes: 0 }] } } }
      : { source: 'topic', divergence_reason: 'Separate garden plan.' }) });
    const middle = { id: root.message_id };
    await act('stack.name', middle.id, { name });
    const last = await setup({ method: 'agent_message', sender: other, reply_to: middle.id, read: true,
      body: 'Bring the blue marker.', reply_without_quote: 'Applies to the whole plan.' });
    await setup({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: middle.id,
      args: { nature: 'Tracking', stands: 'Check the ' + term + ' tomorrow.' } });
    if (ask) await command('message.choose', { message_id: middle.id }, { ordinal: 0 }, { message_revision: 1 });
    else await act('stack.aside', middle.id, { through: last.seq });
    const state = async () => {
      const data = await control({ method: 'agent_view', actor, name: 'topic_messages',
        args: { topic_id, dossier_id: middle.id, limit: 30, exchange_layout: true } });
      const { below, starred, aside_done, aside_revision, trashed } = data.items.find(item => item.id === middle.id).stack_position;
      return { below, starred, aside_done, aside_revision, trashed };
    };
    row.before = await state();
    assert.ok(row.before.below && !row.before.trashed);
    assert.deepEqual(row.before.starred, []);
    if (ask) assert.equal(row.before.aside_done.ask_id, middle.id);
    const press = el => phone ? el.tap() : el.click();
    const center = item => page.locator('#messages [data-center-dossier][data-dossier="' + item.id + '"]:visible');
    const unavailable = () => page.locator('#messages .one-dossier-unavailable[role=status]');
    const shot = phase => page.screenshot({ path: join(out, scenario + '-' + phase + '.png'), animations: 'disabled' });
    const settled = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    async function visit(url, saved = null, deny = null) {
      await page?.close();
      page = await browser.newPage({ viewport: { width, height: phone ? 844 : 890 }, hasTouch: phone,
        isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
      page.setDefaultTimeout(6500);
      page.on('pageerror', error => report.errors.push(error.stack));
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/command' && inspecting) {
          const { kind, target } = request.postDataJSON();
          if (kind !== 'performance.record') report.writes.push({ kind, target, entry: inspecting.entry });
        }
        if (path === '/api/view' && inspecting) {
          const { name, args } = request.postDataJSON();
          if (name === 'topic_messages') inspecting.history.push(args);
          if (name === 'stack_positions') (inspecting.positions ??= []).push(args);
        }
      });
      await page.addInitScript(({ key, saved, look }) => {
        localStorage.setItem('theseus-look', look);
        if (saved) sessionStorage.setItem(key, JSON.stringify({ root: saved, id: saved, single: true, offset: 100, cardTop: 160 }));
      }, { key: JSON.stringify(['theseus.topicPlace', instance_id, actor, topic_id]), saved, look });
      if (deny) await page.route('**/api/view', route => {
        const { name, args } = route.request().postDataJSON();
        const linked = name === 'topic_opening' && args.message_id === middle.id;
        const source = name === 'source' && args.id === middle.id;
        if (!linked && !source) return route.fallback();
        return route.fulfill({ json: { instance_id, error: { code: deny, message: 'Fixture stale link', retryable: false } } });
      });
      await page.goto(url);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    }

    const address = origin + '/?topic=' + topic_id;
    const link = id => address + '&message=' + id + '&land=dossier';
    const reader = () => page.locator('#reader[open]');
    async function destination(entry) {
      row.phase = entry;
      await visit(link(neighbor.id));
      await center(neighbor).waitFor();
      let option;
      if (entry === 'Search') {
        await page.locator('#inline-center-dossier-reply textarea[aria-label]:enabled').waitFor({ state: 'attached' });
        await settled();
        if (phone) await press(page.locator('#inline-center-dossier-reply textarea[aria-label]'));
        else await press(page.locator('#new-message'));
        await press(page.locator('#inline-kind-search'));
        const query = page.getByRole('combobox', { name: /Search/ });
        await query.waitFor();
        const [result] = await Promise.all([
          page.waitForResponse(r => new URL(r.url()).pathname === '/api/view' &&
            r.request().postDataJSON().name === 'search' && r.request().postData().includes(term)),
          query.fill(term),
        ]);
        const found = await result.json();
        assert.ok(found.groups.flatMap(group => group.results).some(item =>
          item.match.field === 'stands' && item.match.dossier_id === middle.id), JSON.stringify(found));
        option = page.getByRole('option').filter({ hasText: name }).filter({ hasText: term });
      } else {
        await page.goto(origin + '/?person=' + other);
        await press(page.locator('#person-shared'));
        option = page.locator('.person-dossiers .person-shared-row').filter({ hasText: 'Garden ' + scenario });
      }
      await option.waitFor();
      return option;
    }
    for (const entry of ['Search', 'Shared']) {
      const option = await destination(entry);
      const item = { entry, history: [] };
      row.visits.push(item);
      inspecting = item;
      await press(option);
      if (mode === 'before') {
        await page.waitForTimeout(1100);
      } else {
        await reader().locator('#source-body').filter({ hasText: body }).waitFor();
        await reader().locator('#writing-body:enabled').waitFor();
      }
      await settled();
      item.open = await reader().isVisible();
      item.center = await page.locator('#messages [data-center-dossier]:visible').getAttribute('data-dossier', { timeout: 250 }).catch(() => null);
      item.title = await reader().count() ? await reader().locator('.reader-title-row').innerText() : '';
      await shot(entry);
      inspecting = null;
      assert.deepEqual(await state(), row.before);
      assert.equal(await unavailable().count(), 0);
      if (mode === 'before') {
        assert.equal(item.open, false);
        assert.equal(item.center, entry === 'Search' ? neighbor.id : null);
        continue;
      }
      assert.ok(item.title.includes(name));
      assert.equal(item.center, null);
      assert.equal(await reader().getByText('closed', { exact: true }).isVisible(), true);
      assert.ok(await reader().evaluate(dialog => dialog.matches(':modal')));
      assert.equal(item.history.length, 1, JSON.stringify(item));
      assert.equal(item.history[0].dossier_id, middle.id);
      item.reply = await reader().locator('#writing-body').isEditable();
      row.checks.push(entry);

      // Both native arrows and the palette use these same buttons. Check
      // true endpoints, the first reply and the return to the exact root.
      const up = reader().getByRole('button', { name: 'Previous message (above)' });
      const down = reader().getByRole('button', { name: 'Next message (below)' });
      assert.ok(await up.isDisabled() && await down.isEnabled());
      if (entry !== 'Search') continue;
      const box = () => reader().boundingBox();
      const begin = await box();
      const progress = reader().getByRole('status').filter({ hasText: 'Opening…' });
      // Hold only the reply source, not the page, to prove that the
      // delayed cue leaves the current words and header in place.
      let release;
      const hold = new Promise(resolve => { release = resolve; });
      await page.route('**/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (name === 'source' && args.id === last.message_id) await hold;
        await route.continue();
      });
      const forward = item.forward = { entry: 'Next', history: [] };
      inspecting = forward;
      try {
        await press(down);
        await progress.waitFor({ timeout: 2500 });
        assert.ok(await reader().locator('#source-body').filter({ hasText: body }).isVisible());
        assert.deepEqual(forward.waiting = await box(), begin);
        await shot('Opening');
      } finally { release(); }
      await reader().locator('#source-body').filter({ hasText: 'Bring the blue marker.' }).waitFor();
      await progress.waitFor({ state: 'hidden' });
      await settled();
      assert.ok(await up.isEnabled());
      assert.equal(await down.isEnabled(), ask);
      assert.ok(await reader().getByText('closed', { exact: true }).isVisible());
      assert.deepEqual(forward.opened = await box(), begin);
      await shot('Next');
      assert.deepEqual(forward.history, []);
      assert.equal(forward.positions?.filter(args => args.message_ids.includes(last.message_id)).length, 1);
      const back = item.back = { entry: 'Previous', history: [] };
      inspecting = back;
      await press(up);
      await reader().locator('#source-body').filter({ hasText: body }).waitFor();
      await settled();
      assert.ok(await up.isDisabled() && await down.isEnabled());
      assert.equal(await progress.count(), 0);
      assert.deepEqual(back.history, []);
      const repeat = item.repeat = { entry: 'Next and Previous again', history: [] };
      inspecting = repeat;
      await press(down);
      await reader().locator('#source-body').filter({ hasText: 'Bring the blue marker.' }).waitFor();
      await press(up);
      await reader().locator('#source-body').filter({ hasText: body }).waitFor();
      await settled();
      assert.deepEqual(repeat.history, []);
      assert.deepEqual(await state(), row.before);
      inspecting = null;
      row.checks.push('Next', 'Previous');
    }
    if (mode !== 'before') {
      row.phase = 'restore';
      await visit(address, middle.id);
      await page.locator('#messages [data-center-dossier]:visible,.one-dossier-caught-up').first().waitFor({ state: 'attached' });
      assert.equal(await center(middle).count() + await reader().count(), 0);
      row.checks.push(row.phase);
      row.phase = 'star';
      await act('message.star', middle.id, { starred: true });
      await visit(link(middle.id));
      await center(middle).locator('.stack-tab-details .stack-closed').waitFor();
      const reply = page.locator('#inline-center-dossier-reply [aria-label="Reply in ' + name + '"]');
      await reply.waitFor({ state: 'attached' });
      assert.equal(await reader().count(), 0);
      assert.ok(row.visits.every(item => item.reply === true) && await reply.isEnabled());
      row.checks.push('Reply parity');
      await act('message.star', middle.id, { starred: false });
      // A reply's source has no receipt for Trash on its root. Delay
      // that source until another client has moved the dossier to Trash.
      row.phase = 'Trash during Next';
      await press(await destination('Search'));
      await reader().locator('#source-body').filter({ hasText: body }).waitFor();
      const next = reader().getByRole('button', { name: 'Next message (below)' });
      const slow = reader().getByRole('status').filter({ hasText: 'Opening…' });
      await page.evaluate(() => {
        window.replyShown = false;
        new MutationObserver(records => {
          if (records.some(record => [...record.addedNodes].some(node => node.textContent.includes('Bring the blue marker.'))) ||
              document.querySelector('#source-body')?.textContent.includes('Bring the blue marker.')) window.replyShown = true;
        }).observe(document.querySelector('#source-body'), { childList: true, subtree: true, characterData: true });
      });
      let resume;
      const paused = new Promise(resolve => { resume = resolve; });
      await page.route('**/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (name === 'source' && args.id === last.message_id) await paused;
        await route.continue();
      });
      inspecting = row.stepTrash = { entry: 'Trash during Next', history: [] };
      await press(next);
      try {
        await slow.waitFor({ timeout: 2500 });
        await act('stack.trash', middle.id, { trashed: true });
      } finally { resume(); }
      await slow.waitFor({ state: 'hidden' });
      await settled();
      assert.equal((await state()).trashed, true);
      row.stepTrash.replyShown = await page.evaluate(() => window.replyShown);
      assert.equal(row.stepTrash.replyShown, false, 'Reader exposed a reply after its root moved to Trash');
      assert.deepEqual(row.stepTrash.history, []);
      assert.equal(row.stepTrash.positions?.filter(args => args.message_ids.includes(last.message_id)).length, 1);
      assert.equal(await reader().locator('#source-body').filter({ hasText: 'Bring the blue marker.' }).count(), 0);
      inspecting = null;
      row.checks.push('Trash during Next');
      await act('stack.trash', middle.id, { trashed: false });
      for (const code of ['FORBIDDEN', 'NOT_FOUND', 'trash']) {
        row.phase = code;
        if (code === 'trash') {
          // Change actual Core state after admission but before Reader gets its source.
          const option = await destination('Search');
          await page.evaluate(() => {
            window.readerOpened = false;
            new MutationObserver(() => { window.readerOpened = true; })
              .observe(document.querySelector('#reader'), { attributeFilter: ['open'] });
          });
          let moved = false;
          await page.route('**/api/view', async route => {
            const { name, args } = route.request().postDataJSON();
            if (moved || name !== 'source' || args.id !== middle.id) return route.continue();
            moved = true;
            await act('stack.trash', middle.id, { trashed: true });
            const response = await route.fetch();
            const source = await response.json();
            row.trashAtSource = source.acts?.trashed;
            await route.fulfill({ response });
          });
          inspecting = { entry: 'Trash during Search', history: [] };
          await press(option);
          await unavailable().waitFor();
          await settled();
          assert.equal(row.trashAtSource, true);
          assert.equal(await page.evaluate(() => window.readerOpened), false);
          assert.equal(await reader().count() + await center(neighbor).count(), 0);
          inspecting = null;
          row.checks.push('Trash during Search');
        }
        await visit(link(middle.id), neighbor.id, code === 'trash' ? null : code);
        await unavailable().waitFor();
        assert.equal(await reader().count() + await page.locator('#messages [data-center-dossier]:visible').count(), 0);
        row.checks.push(code);
      }
    }
    assert.deepEqual(report.errors, []);
    if (mode !== 'before') assert.deepEqual(report.writes, []);
    console.log(scenario, row.visits, row.checks);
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

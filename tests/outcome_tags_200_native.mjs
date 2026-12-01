import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
let browser;

try {
  const { origin, actor, instance_id } = await control({ method: 'ready' });
  await control({ method: 'tools_seed' });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const post = async (topic_id, body, operation_id) => {
    const receipt = await control({ method: 'agent_message', topic_id, body, operation_id, sender: actor, source: 'topic',
      divergence_reason: 'Independent outcome tag fixture.' });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const tag = async (topic_id, message_id, name, operation_id, applied = true) => {
    const receipt = await control({ method: 'stack_act', kind: 'stack.tag', topic_id, message_id, sender: actor,
      args: { name, applied }, operation_id });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  };
  const first = await post('t1', 'Greenhouse seed order', '200-first');
  const second = await post('t1', 'Peas for the garden', '200-second');
  for (let index = 0; index < 37; index++) {
    const name = 'Garden ' + String(index).padStart(2, '0');
    await tag('t1', index < 19 ? first : second, name, '200-' + index);
  }
  await tag('t1', first, 'Seed orders', '200-seed-first');
  await tag('t1', second, 'Seed orders', '200-seed-second');
  await control({ method: 'light_outcome', outcome: 'tags-another', title: 'Another outcome',
    topic: { id: 'tags-another-topic', title: 'Other topic' } });
  const elsewhere = await post('tags-another-topic', 'Seeds for another outcome', '200-other-post');
  await tag('tags-another-topic', elsewhere, 'Seed orders', '200-other-tag');
  await control({ method: 'light_outcome', outcome: 'tags-empty', title: 'Empty tags' });

  const query = { workspace_id: 'w1' };
  const firstPage = await view('dossier_tag_names', query);
  const secondPage = await view('dossier_tag_names', { ...query, cursor: firstPage.next_cursor });
  const lastPage = await view('dossier_tag_names', { ...query, cursor: secondPage.next_cursor });
  assert.deepEqual([firstPage.items.length, secondPage.items.length, lastPage.items.length], [10, 24, 4]);
  assert.equal(lastPage.next_cursor, null);
  for (const { name, dossier_count } of [...firstPage.items, ...secondPage.items, ...lastPage.items]) {
    const found = await view('search', { ...query, query: 'tag:' + JSON.stringify(name), kinds: ['dossier'], limit: 5 });
    assert.equal(found.groups.find(group => group.kind === 'dossier').results.length, dossier_count, name);
  }
  report.countParity = 38;

  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone });
    try {
      const page = await context.newPage(), faults = [], calls = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', error => faults.push(error.message));
      page.on('request', request => {
        if (!request.url().endsWith('/api/view')) return;
        const { name, args } = request.postDataJSON();
        if (name === 'search' || name === 'dossier_tag_names') calls.push({ name, args });
      });
      const activate = locator => phone ? locator.tap() : locator.click();
      await page.goto(origin + '/?workspace=w1');
      await page.locator('body[data-ready=true]').waitFor();
      const section = page.getByRole('region', { name: 'Tags', exact: true });
      await section.waitFor();
      const tags = section.locator('.outcome-tag'), more = section.getByRole('button', { name: 'More tags' });
      assert.equal(await tags.count(), 10);
      const position = async selector => page.locator(selector).evaluate(node => {
        const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom };
      });
      const place = await position('#outcome-tags'), tools = await position('#outcome-tools');
      if (phone) {
        assert.ok(place.top >= (await position('#topic-navigation')).bottom);
        assert.ok(tools.top >= place.bottom);
        const tabs = page.locator('.outcome-tabs');
        assert.equal(await tabs.locator('button').count(), 3);
        await activate(tabs.getByRole('tab', { name: /^Agents/ }));
        await section.waitFor({ state: 'hidden' });
        await activate(tabs.getByRole('tab', { name: /^Topics/ }));
        await section.waitFor();
      } else {
        const agents = await position('#outcome-agents');
        assert.equal(place.left, agents.left);
        assert.ok(place.top >= agents.bottom && tools.top >= place.bottom, JSON.stringify({ place, agents, tools }));
        if (colorScheme === 'light') {
          const tabs = page.locator('.outcome-tabs');
          await page.setViewportSize({ width: 1100, height: 860 });
          await tabs.waitFor({ state: 'hidden' });
          await page.setViewportSize({ width: 1099, height: 860 });
          await tabs.waitFor();
          assert.ok((await position('#outcome-tags')).top >= (await position('#topic-navigation')).bottom);
          await page.setViewportSize({ width, height: 860 });
          await tabs.waitFor({ state: 'hidden' });
        }
      }
      await section.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, label + '-tags.png'), animations: 'disabled' });
      const seed = section.getByRole('button', { name: /Seed orders.*2/ });
      await activate(seed);
      const sheet = page.locator('#new-message-sheet');
      const input = sheet.getByRole('combobox', { name: 'Search this outcome' });
      const options = sheet.getByRole('group', { name: /^Dossiers/ }).getByRole('option');
      await options.filter({ hasText: 'Greenhouse seed order' }).waitFor();
      assert.equal(await input.inputValue(), 'tag:"Seed orders"');
      assert.equal(await input.evaluate(node => node.selectionStart), 'tag:"Seed orders"'.length);
      assert.equal(await options.count(), 2);
      assert.equal(calls.find(call => call.name === 'search').args.workspace_id, 'w1');
      await input.fill('tag:"Seed orders" greenhouse');
      await sheet.locator('#inline-search-scope').filter({ hasText: 'matching “greenhouse”' }).waitFor();
      assert.equal(await options.count(), 1);
      await page.screenshot({ path: join(output, label + '-search.png'), animations: 'disabled' });
      await activate(sheet.getByRole('option', { name: 'Search everywhere' }));
      await sheet.getByRole('combobox', { name: 'Search everywhere' }).waitFor();
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'hidden' });
      await activate(seed);
      await options.filter({ hasText: 'Greenhouse seed order' }).waitFor();
      assert.equal(await input.inputValue(), 'tag:"Seed orders"');
      assert.equal(calls.filter(call => call.name === 'search').at(-1).args.workspace_id, 'w1');
      await input.press('Escape');
      await sheet.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.activeElement?.textContent.includes('Seed orders'));

      const expanded = () => page.waitForFunction(() => document.querySelectorAll('#outcome-tags .outcome-tag').length === 34);
      const overlap = !phone;
      if (overlap) {
        const failContinuation = colorScheme === 'dark';
        let refused = false;
        let capture, release, finish, failure, delayed = false;
        const held = new Promise(resolve => { capture = resolve; });
        const wait = new Promise(resolve => { release = resolve; });
        const completed = new Promise(resolve => { finish = resolve; });
        const delay = async route => {
          const { name, args } = route.request().postDataJSON();
          if (name !== 'dossier_tag_names' || !args.cursor) return route.continue();
          if (delayed) {
            if (!failContinuation || refused) return route.continue();
            refused = true;
            return route.fulfill({ json: { instance_id, error: { code: 'INVALID_ARGUMENT', message: 'Synthetic continuation refusal' } } });
          }
          delayed = true;
          try {
            const response = await route.fetch();
            capture(args.cursor);
            await wait;
            await route.fulfill({ response });
          } catch (error) {
            failure = error;
            capture(null);
          } finally {
            finish();
          }
        };
        await page.route('**/api/view', delay);
        try {
          await more.focus();
          await more.press('Enter');
          const oldCursor = await held;
          if (failure) throw failure;
          await tag('t1', second, 'Garden 36', label + '-overlap-remove', false);
          const freshPage = await view('dossier_tag_names', query);
          assert.notDeepEqual(freshPage.next_cursor, oldCursor);
          if (failContinuation) {
            await section.getByRole('status').filter({ hasText: 'Couldn’t load more tags. Try again.' }).waitFor().catch(async error => {
              const status = await section.locator('.outcome-tags-status').evaluate(node => ({ text: node.textContent, hidden: node.hidden }));
              throw Error(JSON.stringify({ refused, status, tagCount: await tags.count(), calls: calls.filter(call => call.name === 'dossier_tag_names') }), { cause: error });
            });
            assert.equal(refused, true);
            assert.equal(await tags.count(), 10);
            const beforeRetry = calls.length;
            await more.press('Enter');
            await expanded();
            const retry = calls.slice(beforeRetry).filter(call => call.name === 'dossier_tag_names');
            assert.deepEqual(retry.map(call => call.args.cursor ?? null), [null, freshPage.next_cursor]);
            const continuation = await view('dossier_tag_names', { ...query, cursor: freshPage.next_cursor });
            const expected = [...freshPage.items, ...continuation.items].map(tag => tag.name);
            assert.deepEqual(await tags.locator('span').allTextContents(), expected);
          }
          await expanded();
          assert.equal(await section.getByRole('button', { name: /Garden 36/ }).count(), 0);
          assert.deepEqual(calls.filter(call => call.name === 'dossier_tag_names' && call.args.cursor).at(-1).args.cursor,
            freshPage.next_cursor);
          assert.equal(await tags.nth(10).evaluate(node => node === document.activeElement), true);
          if (failContinuation) {
            report.retry = { beganAtPageOne: true, refreshedCursor: true, allExpectedTags: true, focus: true };
          } else {
            report.overlap = { onePress: true, refreshedCursor: true, focus: true };
          }
        } finally {
          release();
          if (delayed) await completed;
          await page.unroute('**/api/view', delay);
        }
        if (failure) throw failure;
        await tag('t1', second, 'Garden 36', label + '-overlap-restore');
        await section.getByRole('button', { name: /Garden 36/ }).waitFor();
        await expanded();
      } else {
        await activate(more);
        await expanded();
      }
      await activate(more);
      await more.waitFor({ state: 'hidden' });
      assert.equal(await tags.count(), 38);
      assert.equal(new Set(await tags.allTextContents()).size, 38);
      if (!overlap) assert.equal(calls.filter(call => call.name === 'dossier_tag_names' && call.args.cursor).length, 2);

      await tag('t1', second, 'Seed orders', label + '-remove', false);
      await section.getByRole('button', { name: /Seed orders.*1/ }).waitFor();
      assert.equal(await tags.count(), 38, 'a refresh preserves the pages already opened');
      await tag('t1', second, 'Seed orders', label + '-restore');
      await seed.waitFor();

      await page.goto(origin + '/?workspace=tags-empty');
      await page.locator('body[data-ready=true]').waitFor();
      await section.waitFor({ state: 'hidden' });
      assert.deepEqual(faults, []);
      report.cases.push({ width, colorScheme, layout: true, count: true, search: true, focus: true, pagination: true, refresh: true, empty: true });
      console.log('PASS', label);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'outcome-tags-results.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.cases.length, 4);
assert.deepEqual(report.overlap, { onePress: true, refreshedCursor: true, focus: true });
assert.deepEqual(report.retry, { beganAtPageOne: true, refreshedCursor: true, allExpectedTags: true, focus: true });
assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');

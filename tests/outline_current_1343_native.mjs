// Real nested folders and navigation. Check the live computed colors at every
// palette value without making a separate Core read for each swatch.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', quick] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const hues = 'red orange yellow green blue violet white salmon apricot butter sage sky lavender'.split(' ');
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser, serial = 0;
const commit = async args => {
  const receipt = await control({ ...args, operation_id: 'sidebar-' + ++serial });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

async function colors(locator, role, expected = role === 'folder' ? 2 : 1) {
  const report = await locator.evaluate((row, { role, hues, expected }) => {
    const root = document.documentElement, saved = root.dataset.highlight;
    const probe = document.createElement('span'), failures = [], ratios = {};
    probe.style.cssText = 'position:absolute;color:var(--highlight-ink);background:var(--highlight)';
    document.body.append(probe);
    const dot = document.createElement('span');
    dot.style.cssText = 'position:absolute;background:var(--ink)';
    row.append(dot);
    const luminance = rgb => rgb.match(/\d+/g).slice(0, 3).reduce((sum, x, i) => {
      const s = x / 255;
      return sum + [0.2126, 0.7152, 0.0722][i] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
    }, 0);
    const pip = row.querySelector('.rail-pip'), unread = pip?.dataset.lands === 'unread';
    const wait = row.querySelector(role === 'outcome' ? '.ol-conversation-waiting:not([hidden])' : '.rail-need');
    const text = expected === 1 ? 'Ask' : expected + ' Asks';
    if (!Number.isSafeInteger(expected) || expected < 1 || wait?.textContent !== text ||
        wait?.title !== (expected === 1 ? '1 Ask' : text) + ' waiting on you')
      failures.push([role, 'Ask label', wait?.textContent, wait?.title]);
    if (role === 'outcome' && pip?.hasAttribute('data-lands')) failures.push([role, 'actionable pip']);
    for (const hue of hues) {
      root.dataset.highlight = hue;
      const { color: ink, backgroundColor: fill } = getComputedStyle(probe);
      const [low, high] = [luminance(ink), luminance(fill)].sort((a,b) => a-b);
      ratios[hue] = +((high + .05) / (low + .05)).toFixed(2);
      const check = (element, prop, expected, pseudo = null) => {
        const got = element && getComputedStyle(element, pseudo)[prop];
        if (got !== expected) failures.push([role, hue, element?.className?.baseVal ?? element?.className, prop, expected, got]);
      };
      check(row, 'backgroundColor', fill);
      check(row, 'color', ink);
      const labels = role === 'outcome' ? '.ol-title,.ol-name,.ol-disclosure,.ol-name-line,.ol-conversation-control'
        : role === 'folder' ? '.ol-folder-title,.glyph' : '.topic-rail-title';
      for (const node of row.querySelectorAll(labels)) check(node, 'color', ink);
      // A read Ask still has the quiet pip. Only an unread pip is a destination.
      check(pip, 'width', '4px');
      check(pip, 'height', '8px');
      check(pip, 'backgroundColor', getComputedStyle(dot).backgroundColor);
      check(pip, 'pointerEvents', role !== 'outcome' && unread ? 'auto' : 'none');
      check(wait, 'color', ink);
      check(wait, 'backgroundColor', 'rgba(0, 0, 0, 0)');
      check(wait, 'borderTopColor', ink);
      check(wait, 'borderTopStyle', 'solid');
      check(wait, 'borderTopWidth', '1px');
    }
    root.dataset.highlight = saved;
    dot.remove();
    probe.remove();
    return { failures, ratios, unread: !!unread, wait: !!wait };
  }, { role, hues, expected });
  assert.deepEqual(report.failures.slice(0, 3), []);
  return report;
}

try {
  const { actor, agent, origin, instance_id: instance } = await control({ method: 'ready' });
  const topics = [{ id: 'filed', title: 'Labs Topics' }, { id: 'sibling', title: 'Next review' },
    { id: 'unfiled', title: 'Other topic' }];
  for (const reply of await control({ method: 'navigation_topics', topics })) assert.equal(reply.status, 'committed');
  const folder = async args => (await commit({ method: 'folder', kind: 'folder.create', args, target: { workspace_id: 'w1' } })).folder.id;
  const parent = await folder({ name: 'Projects' });
  const child = await folder({ name: 'Labs', parent_id: parent, topic_ids: ['filed', 'sibling'] });
  const alias = await folder({ name: 'Also here' });
  await commit({ method: 'folder', kind: 'folder.place', args: { topic_ids: ['filed'], mode: 'alias', dest: alias }, target: { workspace_id: 'w1' } });
  const { conversation } = await control({ method: 'agent_view', actor, name: 'conversation', args: { workspace_id: 'w1' } });
  for (const id of ['filed', 'sibling', 'unfiled', conversation.topic_id]) {
    const member = id === conversation.topic_id;
    await commit({ method: 'agent_message', topic_id: id, sender: agent, join: !member, member, whole_topic: true,
      body: 'Which page?', post_args: { divergence_reason: 'Separate question for this fixture.', addressees: [actor], intent: 'ask',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: 'Which page?',
          options: ['First', 'Second'], default: 'First', reason: null }] } } });
  }
  const { wait_counts: counts } = (await control({ method: 'agent_view', actor, name: 'workspace_counts',
    args: { workspace_ids: ['w1'] } })).items[0];
  const outcomeAsks = counts.questions + counts.to_accept;
  assert.ok(outcomeAsks >= 4);
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of quick ? ['paper'] : ['paper', '', 'black']) for (const colorScheme of quick ? ['light'] : ['light', 'dark'])
    for (const width of [1280, 390]) {
      const phone = width === 390, label = [look || 'bookends', colorScheme, width].join('-');
      const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
        colorScheme, reducedMotion: 'reduce' });
      const record = { label, errors: [] };
      results.push(record);
      const page = await context.newPage();
      try {
        page.setDefaultTimeout(7000);
        page.on('pageerror', e => record.errors.push(e.message));
        const reads = [];
        page.on('request', r => {
          if (r.url().endsWith('/api/view') && r.postDataJSON().name === 'workspace_topics') reads.push(r.postDataJSON().args);
        });
        await page.addInitScript(({ instance, actor, look }) => {
          localStorage.setItem('theseus-look', look);
          localStorage.setItem('theseus-highlight', '2');
          sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
        }, { instance, actor, look });
        const scope = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
        const name = id => scope.locator('.ol-folder[data-folder-id="' + id + '"] > .ol-folder-name');
        const row = id => scope.locator('a[data-topic-id="' + id + '"]:not([data-folder-alias])');
        const act = node => phone ? node.tap() : node.click();
        const drawer = async () => {
          await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
          if (phone && !await page.locator('#rail.open').count()) await page.locator('#rail-open').tap();
        };
        const shot = async stage => {
          if (colorScheme === 'light') await scope.screenshot({ path: join(output, label + '-' + stage + '.png') });
        };
        const marked = async id => {
          const nodes = scope.locator('.ol-folder-name[data-current-topic]');
          assert.deepEqual(await nodes.evaluateAll(list => list.map(node => node.parentElement.dataset.folderId)), id ? [id] : []);
        };
        await page.goto(origin + '/?topic=filed');
        await drawer();
        if (await scope.locator('.ol-disclosure').getAttribute('aria-expanded') === 'false') await act(scope.locator('.ol-disclosure'));
        await name(parent).locator('.rail-need').waitFor();
        await marked(parent);
        assert.equal(await row('filed').count(), 0);
        assert.ok(!reads.some(args => args.folder_id), 'No hidden lists fetched');
        record.folder = await colors(name(parent), 'folder');
        assert.ok(record.folder.wait && record.folder.unread);
        await shot('closed');
        if (!phone) {
          const rowName = name(parent);
          const fill = () => rowName.evaluate(node => {
            const buttons = node.nextElementSibling.querySelector('.ol-folder-create-buttons');
            return { row: getComputedStyle(node).backgroundColor, controls: getComputedStyle(buttons).backgroundColor };
          });
          const current = (await fill()).row;
          const primary = await page.evaluate(() => /Mac/.test(navigator.platform) ? 'Meta' : 'Control');
          await page.keyboard.press('Tab');
          await rowName.focus();
          assert.equal(await rowName.evaluate(node => node.matches(':focus-visible')), true);
          assert.deepEqual(await fill(), { row: current, controls: current });
          await shot('closed-focus');
          await rowName.evaluate(node => node.blur());
          await rowName.hover();
          assert.deepEqual(await fill(), { row: current, controls: current });
          await shot('closed-hover');
          await rowName.click({ modifiers: [primary] });
          assert.equal(await rowName.getAttribute('aria-selected'), 'true');
          assert.deepEqual(await fill(), { row: 'rgb(22, 75, 72)', controls: 'rgb(22, 75, 72)' });
          await rowName.click({ modifiers: [primary] });
        }
        await act(name(parent).locator('.ol-folder-title'));
        await name(child).waitFor();
        await marked(child);
        await act(name(child).locator('.ol-folder-title'));
        await row('filed').locator('.rail-need').waitFor();
        await marked(null);
        record.topic = await colors(row('filed'), 'topic');
        assert.ok(record.topic.wait);
        await shot('topic');
        await act(name(child).locator('.ol-folder-title'));
        await marked(child);
        await act(name(parent).locator('.ol-folder-title'));
        await marked(parent);
        await act(row('unfiled'));
        await page.waitForURL(/topic=unfiled/);
        await drawer();
        await scope.locator('a[data-topic-id="unfiled"][aria-current=page]').waitFor();
        await marked(null);
        await colors(row('unfiled'), 'topic');
        await act(scope.locator('.ol-name'));
        await page.locator('#outline .ol-outcome[data-workspace-id="w1"] .ol-name[aria-current=page]').waitFor({ state: 'attached' });
        await drawer();
        await marked(null);
        await scope.locator('.ol-conversation-waiting').waitFor();
        // Only the unfiled Ask is on a visible topic. Both nested Asks still count.
        record.outcome = await colors(scope.locator('.ol-row'), 'outcome', outcomeAsks - 1);
        await shot('outcome');
        assert.deepEqual(record.errors, []);
        console.log(label, 'passed');
      } catch (error) {
        record.error = error.stack;
        await page.screenshot({ path: join(output, label + '-error.png') }).catch(() => {});
        throw error;
      } finally {
        await context.close();
      }
    }

  // The other window moves the selected topic into a folder which has
  // already loaded an alias. Keep both old lists cached through the move.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const gate = Promise.withResolvers();
  let delayed = 0, reached = false;
  try {
    await page.addInitScript(({ instance, actor }) =>
      sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true })),
      { instance, actor });
    await page.goto(origin + '/?topic=filed');
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    const scope = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
    const name = id => scope.locator('.ol-folder[data-folder-id="' + id + '"] > .ol-folder-name');
    const childRow = id => scope.locator('.ol-folder[data-folder-id="' + id + '"] a[data-topic-id=filed]');
    const disclosure = scope.locator('.ol-disclosure');
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
    await name(parent).locator('.rail-need').waitFor();
    await name(parent).locator('.ol-folder-title').click();
    await name(child).locator('.rail-need').waitFor();
    await name(child).locator('.ol-folder-title').click();
    await childRow(child).locator('.rail-need').waitFor();
    await name(alias).locator('.ol-folder-title').click();
    await childRow(alias).locator('.ol-alias-arrow').waitFor();
    await name(alias).locator('.ol-folder-title').click();
    await childRow(child).focus();
    await page.mouse.move(650, 300);
    await page.route('**/api/view*', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name === 'workspace_topics' && args.scope === 'root' && args.selected_topic_id) {
        const response = await route.fetch();
        const home = (await response.json()).selected_home;
        if (home?.home === alias) reached = true;
        return route.fulfill({ response });
      }
      if (reached && name === 'workspace_topics' && [child, alias].includes(args.folder_id)) {
        ++delayed;
        await gate.promise;
      }
      await route.continue().catch(() => {});
    });
    await commit({ method: 'folder', kind: 'folder.place', args: { topic_ids: ['filed'], mode: 'move', dest: alias },
      target: { workspace_id: 'w1' } });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await scope.locator('.ol-folder[data-folder-id="' + alias + '"] > [data-current-topic]').waitFor();
    const selected = scope.locator('a[data-topic-id=filed][aria-current=page]:visible');
    assert.equal(await selected.count(), 0);
    await scope.screenshot({ path: join(output, 'moved-closed.png') });
    await name(alias).focus();
    await page.keyboard.press('ArrowRight');
    await selected.waitFor();
    assert.equal(await selected.count(), 1);
    assert.equal(await childRow(alias).getAttribute('aria-current'), 'page');
    assert.equal(await childRow(alias).getAttribute('data-folder-alias'), null);
    await scope.screenshot({ path: join(output, 'moved-open.png') });
    assert.ok(delayed > 0);
    console.log('Moved while folder reads waited:', delayed);
  } finally {
    gate.resolve();
    await context.close();
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const stopped = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ engine, results, stopped, errors: errors() }, null, 2));
  assert.equal(stopped.code, 0);
  assert.equal(errors(), '');
}

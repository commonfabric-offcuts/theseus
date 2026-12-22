// Run this driver against both checkouts. --before records the unmodified
// rail with the same fixture, viewport, system appearance and saved folds.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['rails.css', 'look.mjs', 'rail-prefs.mjs', 'pane-keys.mjs', 'outline-rail.mjs',
  ...(before ? [] : ['soft-monograms.mjs', 'rail-topic-fold.mjs'])]);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser;
const long = 'Long ' + 'm'.repeat(295);
const names = ['Community garden', 'Harbor cleanup', 'School garden', 'Tomato club', 'Inland walks',
  'Civic grounds', 'Trail makers', long, 'Beach walks', 'Ferry service', 'Bus stop', 'Fresh bread',
  'Autumn leaves', 'Rest day', 'Public pool', 'Garden tools', 'Museum opening', 'Open market', 'Youth sports'];
const pref = '.look-switch[data-switch=oneOutcome]';
const tile = id => '.ol-tile[aria-controls="ol-topics-' + id + '"]';
const current = '.ol-outcome[data-open]:not([hidden])';
const key = 'theseus-one-outcome';
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function colors(origin) {
  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  try {
    for (const [id, color] of [['garden-1', 'Green'], ['garden-2', 'Blue']]) {
      await page.goto(origin + '/?workspace=' + id);
      await page.locator('body[data-ready=true]').waitFor();
      await page.getByRole('button', { name: 'Color for this outcome', exact: true }).click();
      const response = page.waitForResponse(r => r.request().method() === 'POST' &&
        r.request().postDataJSON()?.kind === 'outcome.color_set');
      await page.getByRole('dialog', { name: 'Outcome color' }).getByRole('button', { name: color, exact: true }).click();
      assert.equal((await (await response).json()).status, 'committed');
    }
  } finally { await page.close(); }
}

async function seed(from, to, agent, actor) {
  const workspaces = names.slice(from - 1, to - 1).map((title, i) => ({ id: 'garden-' + (from + i), title, team: [agent] }));
  await control({ method: 'navigation_workspaces', workspaces });
  if (from > 1) return;
  const topics = ['Bulb planting', 'Photo day', 'Signage', 'Field trip', 'Lunch tasting', 'Greenhouse',
    'Greenhouse vent fix', 'Worm bin', 'Parent volunteers', 'Raised beds', 'Bed 3 soil mix', 'Class schedule',
    'New planting', 'Roof garden', 'Seed bank', 'Tree care', 'Garden shed', 'Tool library', 'Winter garden',
    'Tool order', 'Seed swap', 'Outdoor classroom', 'Flower beds', 'Mulch delivery', 'Gates'];
  await control({ method: 'navigation_topics', topics: [
    ...[4, 5].flatMap(n => topics.map((title, i) => ({ id: 'extra-' + n + '-' + i,
      workspace_id: 'garden-' + n, title: (n === 4 ? 'Club' : 'Walk') + ' · ' + title }))),
    ...topics.map((title, i) => ({ id: 'school-' + i, workspace_id: 'garden-3', title })),
    { id: 'water', title: 'Seaside parking', workspace_id: 'garden-2' },
    { id: 'seeds', title: 'Rain barrels', workspace_id: 'garden-1' },
  ] });
  let parent;
  for (const name of ['Summer', 'Watering rota', 'Weekdays']) {
    const result = await control({ method: 'folder', kind: 'folder.create', args: { name, parent_id: parent },
      target: { workspace_id: 'garden-3' }, operation_id: 'folders-' + name.split(' ')[0] });
    parent = result.result.folder.id;
  }
  for (const id of ['water', 'seeds']) {
    const body = id === 'water' ? 'Can we meet at the pier?' : 'Rain barrels are ready.';
    await control({ method: 'agent_message', whole_topic: true, topic_id: id, join: true, operation_id: 'post-' + id,
      body, post_args: { divergence_reason: 'Separate update about the next visit.',
        ...(id === 'water' ? { addressees: [actor], intent: 'ask',
          ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: body,
            options: ['Yes', 'No'], default: 'Yes', reason: null }] } } : {}) } });
  }
}

async function check(origin, size, width, look, colorScheme, navigate = false) {
  const phone = width === 390;
  const name = [size, width, look, colorScheme].join('-') + (navigate ? '-navigation' : '');
  const result = { name, errors: [] };
  if (!navigate) report.push(result);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
    hasTouch: phone, colorScheme, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6500);
  let leaving = false;
  const leave = async action => {
    leaving = true;
    try { await action(); } finally { leaving = false; }
  };
  // Only the outgoing WebKit document can cancel pending fixture views.
  // Keep exact occurrences separate from errors while the page is active.
  page.on('pageerror', error => {
    const message = error.stack?.split('\n')[0] ?? error.message;
    if (engine === 'webkit' && leaving && message === 'Fetch API cannot load ' + origin + '/api/view due to access control checks.')
      (result.unload ??= []).push(message);
    else result.errors.push(message);
  });
  const capture = async suffix => {
    await frames(page);
    await page.screenshot({ path: join(output, name + '-' + suffix + '.png') });
  };
  const ready = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    await page.waitForFunction(n => document.querySelectorAll('.ol-outcome').length === n &&
      !document.documentElement.hasAttribute('data-rails-reading'), size);
    if (phone && !await page.locator('#rail.open').count()) await page.locator('#rail-open').tap();
    await page.locator('#outline').waitFor();
    await frames(page);
  };
  const top = () => page.locator('#rail').evaluate(el => { el.scrollTop = 0; });
  const saved = () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('aim-next.outline-open.'))
    .map(k => [k, localStorage.getItem(k)]));
  const toggle = async value => {
    await page.locator('#settings-open').click();
    if (phone) await page.locator('#settings-dialog .settings-back').tap();
    await page.locator('[data-section="Side rail"]').click();
    await page.locator(pref + ' button[data-value="' + value + '"]').click();
    assert.equal(await page.evaluate(k => localStorage.getItem(k) || '', key), value);
    await page.locator('#settings-dialog .settings-close:visible').click();
    await top();
    await frames(page);
  };
  try {
    await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    await page.goto(origin + '/?topic=' + (size === 1 ? 't1' : 'school-9'));
    await ready();
    if (size === 1) result.build = await verifyPencilBuild(page, build);
    const strip = page.locator('.ol-strip');
    const active = page.locator(current);
    const verify = async (...ids) => {
      for (const id of ids) await page.locator(tile(id) + '[aria-pressed=true]').waitFor();
      assert.deepEqual(await active.evaluateAll(rows => rows.map(row => row.dataset.workspaceId)), ids);
      assert.equal(await page.locator('.ol-tile[aria-controls]').count(), size);
      assert.equal(await page.locator('.ol-plus').count(), 1);
      assert.equal(await page.locator('.ol-tile[aria-pressed=true]').count(), ids.length);
      assert.equal(await page.locator('.ol-tile[aria-pressed=true][data-dot], .ol-tile[aria-current]').count(), 0);
    };
    if (navigate) {
      await toggle('on');
      if (phone) await page.locator('#rail-close').tap();
      const reached = new Set(['garden-3']);
      const arrival = async (topic, id) => {
        await page.waitForURL(url => url.searchParams.get('topic') === topic);
        await ready();
        reached.add(id);
        await verify(...[...reached].sort());
        await capture('from-' + topic);
        if (phone) await page.locator('#rail-close').tap();
      };
      await page.locator(phone ? '#phone-for-you' : '.for-you-window .floating-window-title').first().click();
      const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
      const scope = panel.locator('.for-you-scope-link');
      await scope.waitFor();
      const question = panel.locator('.for-you-list-row').filter({ hasText: 'Seaside parking' });
      if (!await question.isVisible()) await scope.click();
      await question.locator('a.for-you-dossier').click();
      await arrival('water', 'garden-2');
      await page.locator('#inline-writing-body').press('Alt+s');
      const sheet = page.locator('#new-message-sheet');
      await sheet.getByRole('group', { name: 'Search scope' }).getByRole('button', { name: /All my outcomes/ }).click();
      await sheet.locator('#inline-search-query').fill('Rain barrels');
      await sheet.getByRole('option').filter({ hasText: 'Rain barrels' }).first().click();
      await arrival('seeds', 'garden-1');
      await page.goBack();
      await arrival('water', 'garden-2');
      await page.goForward();
      await arrival('seeds', 'garden-1');
      await leave(() => page.goto(origin + '/?topic=school-9'));
      await arrival('school-9', 'garden-3');
      result.arrivals = ['For you', 'Search', 'Back', 'Forward', 'link'];
      if (phone) await page.locator('#rail-open').tap();
      await page.locator(tile('garden-3')).click();
      await verify('garden-3');
      const other = page.locator(tile('garden-1'));
      const label = await other.getAttribute('aria-label');
      const place = await active.boundingBox();
      await control({ method: 'agent_message', whole_topic: true, topic_id: 'seeds', operation_id: 'live-' + width,
        body: 'The second barrel arrived.', post_args: { divergence_reason: 'Separate delivery on the next visit.' } });
      await page.waitForFunction(({ selector, label }) => {
        const b = document.querySelector(selector);
        return b.dataset.dot === 'new' && b.getAttribute('aria-label') !== label;
      }, { selector: tile('garden-1'), label });
      await verify('garden-3');
      assert.deepEqual(await active.boundingBox(), place);
      report.find(row => row.name === name.replace('-navigation', '')).arrivals = [...result.arrivals, 'live update'];
      return;
    }
    const rows = page.locator('.ol-outcome');
    if (size > 1) {
      for (const id of ['garden-1', 'garden-3']) {
        const fold = page.locator('.ol-outcome[data-workspace-id="' + id + '"] .ol-disclosure').first();
        if (await fold.getAttribute('aria-expanded') === 'false') await fold.click();
      }
      await page.locator('#ol-topics-garden-1 a[data-topic-id=seeds]').waitFor();
      await page.locator('#ol-topics-garden-3 a[data-topic-id=school-9]').waitFor();
      await top();
    }
    await capture('off');
    result.rail = await page.locator('#rail').boundingBox();
    result.off = await rows.evaluateAll(lis => lis.map(li => [li.dataset.workspaceId, li.hasAttribute('data-open'),
      li.offsetTop, li.offsetHeight, li.offsetWidth]));
    assert.equal(await page.locator('.ol-strip').count(), 0);
    if (before) return;
    const initial = await saved();
    assert.equal(await page.locator(pref + ' [aria-pressed=true]').textContent(), 'Off');
    await toggle('on');
    if (size === 1) {
      assert.equal(await page.locator('.ol-strip').count(), 0);
      await capture('one');
      return;
    }
    await verify('garden-3');
    const fold = active.locator('.ol-topic-more');
    const pager = active.locator('.ol-core-more');
    await fold.waitFor();
    assert.equal(await fold.getAttribute('aria-expanded'), 'true');
    await capture('on');
    const tree = active.locator(':scope > .ol-topics');
    const currentRow = await tree.locator('a[aria-current=page]').boundingBox();
    const port = await tree.boundingBox();
    assert.ok(currentRow.y >= port.y - 1 && currentRow.y + currentRow.height <= port.y + port.height + 1,
      'current topic fully visible on activation ' + JSON.stringify({ currentRow, port }));
    result.metrics = await page.evaluate(() => {
      const rect = s => document.querySelector(s).getBoundingClientRect();
      return { strip: rect('.ol-strip'), tile: rect('.ol-tile'), face: rect('.ol-tile span'),
        tree: rect('.ol-outcome[data-open]>.ol-topics'), foot: rect('.rail-foot'),
        letters: [...document.querySelectorAll('.ol-tile')].map(e => e.textContent),
        dots: [...document.querySelectorAll('.ol-tile[data-dot]')].map(e => [e.dataset.dot, e.getAttribute('aria-label')]) };
    });
    console.log(name, JSON.stringify(result.metrics));
    assert.equal(result.metrics.strip.width, phone ? 52 : 40);
    assert.equal(result.metrics.tile.height, phone ? 44 : 28);
    assert.equal(result.metrics.face.width, 28);
    if (phone) assert.equal(await tree.evaluate(el => getComputedStyle(el).overflowY), 'visible');
    else assert.ok(Math.abs(result.metrics.tree.bottom - 900) < 2);
    assert.ok(Math.abs(result.metrics.foot.bottom - (phone ? 844 : 900)) < 2);
    if (!phone) assert.ok(result.metrics.strip.bottom <= result.metrics.foot.top + 1);
    assert.notEqual(await page.locator(tile('garden-1')).textContent(), await page.locator(tile('garden-6')).textContent());
    assert.equal(await page.locator(tile('garden-1')).getAttribute('data-color'), 'green');
    assert.equal(await page.locator(tile('garden-2')).getAttribute('data-color'), 'blue');
    assert.equal(await page.locator(tile('garden-2')).getAttribute('data-dot'), 'waiting');
    assert.equal(await page.locator(tile('garden-1')).getAttribute('data-dot'), 'new');
    // The expanded default is independent of the ordinary seven-row fold.
    const quiet = async button => {
      await button.waitFor();
      assert.deepEqual(await button.evaluate(el => {
        const style = getComputedStyle(el);
        return [style.borderWidth, style.backgroundColor, el.offsetHeight];
      }), ['0px', 'rgba(0, 0, 0, 0)', phone ? 44 : 28]);
    };
    await quiet(pager);
    await fold.click();
    assert.equal(await fold.getAttribute('aria-expanded'), 'false');
    assert.equal(await pager.isVisible(), false);
    await capture('folded');
    await page.locator(tile('garden-1')).click();
    await page.locator(tile('garden-3')).click();
    assert.equal(await fold.getAttribute('aria-expanded'), 'false');
    await fold.click();
    assert.equal(await fold.getAttribute('aria-expanded'), 'true');
    for (const title of ['Summer', 'Watering rota']) {
      const folder = active.locator('.ol-folder-name').filter({ hasText: title });
      if (await folder.getAttribute('aria-expanded') !== 'true') await folder.click();
    }
    await active.locator('.ol-folder-name').filter({ hasText: 'Weekdays' }).waitFor();
    await top();
    const outer = page.locator('#rail');
    const scrollport = phone ? outer : tree;
    await scrollport.evaluate(el => { el.scrollTop = 80; });
    await frames(page);
    const position = await scrollport.evaluate(el => el.scrollTop);
    assert.ok(position > 0);
    assert.equal(await (phone ? tree : outer).evaluate(el => el.scrollTop), 0);
    assert.equal(await tree.evaluate(el => el.hasAttribute('data-scrolled')), !phone);
    await page.locator(tile('garden-1')).click();
    await verify('garden-1');
    await page.locator(tile('garden-3')).click();
    await verify('garden-3');
    await frames(page);
    assert.equal(await tree.evaluate(el => el.scrollTop), phone ? 0 : position);
    await active.locator('.ol-folder-name').filter({ hasText: 'Weekdays' }).waitFor();
    result.restored = position;
    if (size === 20) {
      const third = page.locator(tile('garden-3')), fourth = page.locator(tile('garden-4'));
      const fifth = page.locator(tile('garden-5')), shared = page.locator('.ol-list[data-stacked]');
      const stack = async (count, suffix) => {
        const ids = Array.from({ length: count }, (_, i) => 'garden-' + (i + 3));
        await verify(...ids);
        await shared.waitFor();
        for (const id of ids.slice(0, 3)) {
          const box = page.locator('#ol-topics-' + id);
          const more = box.locator('.ol-topic-more');
          await more.waitFor();
          assert.equal(await more.getAttribute('aria-expanded'), 'true');
          if (id !== 'garden-3') await quiet(box.locator('.ol-core-more'));
          assert.ok(await box.evaluate(el => el.clientHeight > 600 && el.scrollHeight <= el.clientHeight + 1));
        }
        await top();
        const port = phone ? outer : shared;
        await port.evaluate(el => { el.scrollTop = el.querySelector('[data-workspace-id="garden-4"]').offsetTop -
          el.querySelector('[data-workspace-id="garden-3"]').offsetTop - 135; });
        await frames(page);
        assert.ok(await port.evaluate(el => el.scrollTop > 0 && el.scrollHeight > 2 * el.clientHeight));
        assert.equal(await (phone ? shared : outer).evaluate(el => el.scrollTop), 0);
        assert.equal(await strip.locator('[aria-pressed=true]').evaluateAll(tiles =>
          tiles.every(el => getComputedStyle(el.firstChild).boxShadow.endsWith(' 2px'))), true);
        await capture(suffix);
      };
      const onlyNew = page.locator('#outline-only-new');
      await onlyNew.click();
      await page.locator('.ol-tile[aria-pressed=true]').click({ modifiers: ['Meta'] });
      assert.equal(await onlyNew.getAttribute('aria-pressed'), 'true');
      await onlyNew.click();
      await verify('garden-3');
      await third.click({ modifiers: ['Meta'] });
      await verify('garden-3');
      await fourth.click({ modifiers: ['Meta'] });
      await stack(2, 'two');
      await fifth.press('Meta+Enter');
      await stack(3, 'three');
      await fifth.press('Space');
      await verify('garden-3', 'garden-4');
      await fifth.press('Meta+Space');
      await verify('garden-3', 'garden-4', 'garden-5');
      await third.click();
      await page.locator(tile('garden-7')).click({ modifiers: ['Shift'] });
      await stack(5, 'range');
      await leave(() => page.reload());
      await ready();
      await verify('garden-3', 'garden-4', 'garden-5', 'garden-6', 'garden-7');
      // The visible page need not belong to the saved set.
      await fourth.click();
      await fifth.click({ modifiers: ['Meta'] });
      await leave(() => page.reload());
      await ready();
      await verify('garden-4', 'garden-5');
      await page.locator('#ol-topics-garden-4 .ol-topic-more').waitFor();
      await fifth.scrollIntoViewIfNeeded();
      await top();
      await capture('restored');
      // On a reloaded document only initial startup restores the exact set.
      await toggle('');
      await toggle('on');
      await verify('garden-3', 'garden-4', 'garden-5');
      await page.locator('#ol-topics-garden-3 a[aria-current=page]').waitFor();
      await fifth.scrollIntoViewIfNeeded();
      await top();
      await capture('reenabled');
      await third.click();
      if (phone) {
        // Exercise the pointer timer and the synthesized click after release.
        // Playwright has tap but no cross-engine hold primitive.
        const finger = { pointerId: 12, pointerType: 'touch', isPrimary: true, clientX: 20, clientY: 180 };
        await fourth.dispatchEvent('pointerdown', finger);
        await page.locator(tile('garden-4') + '[aria-pressed=true]').waitFor();
        await fourth.dispatchEvent('pointerup', finger);
        await fourth.dispatchEvent('click', { detail: 1 });
        await verify('garden-3', 'garden-4');
        await third.tap();
        await verify('garden-3');
        await fourth.dispatchEvent('pointerdown', finger);
        await fourth.dispatchEvent('pointermove', { ...finger, clientY: 215 });
        await page.waitForTimeout(550);
        await fourth.dispatchEvent('pointercancel', finger);
        await verify('garden-3');
      }
      result.stacked = [2, 3, 5];
    }
    if (size === 20) {
      const last = strip.locator('button[aria-controls]').last();
      // Drive the actual arrow sequence, including rows outside the strip.
      await page.locator(tile('garden-3')).focus();
      await top();
      const remaining = await last.evaluate(el => {
        const siblings = [...el.parentElement.children];
        return siblings.indexOf(el) - siblings.indexOf(document.activeElement);
      });
      assert.ok(remaining > 0);
      for (let step = 0; step < remaining; step++) await page.keyboard.press('ArrowDown');
      assert.ok(await last.evaluate(el => el.matches(':focus')));
      await page.keyboard.press('Enter');
      assert.equal(await last.getAttribute('aria-pressed'), 'true');
      assert.ok(await strip.evaluate(el => el.scrollTop > 0));
      if (phone) {
        await page.keyboard.press('ArrowDown');
        const plus = strip.locator('.ol-plus');
        assert.ok(await plus.evaluate(el => el.matches(':focus') && el.getBoundingClientRect().bottom <= innerHeight + 1));
        await page.keyboard.press('ArrowUp');
        assert.ok(await last.evaluate(el => el.matches(':focus')));
      } else assert.equal(await outer.evaluate(el => el.scrollTop), 0);
      await capture('last');
      await page.locator(tile('garden-3')).click();
    }
    await outer.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await frames(page);
    assert.ok(await page.locator('#settings-open').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1));
    await capture('foot');
    await top();
    const harbor = page.locator(tile('garden-2'));
    if (!phone) await harbor.hover();
    else await harbor.focus();
    await page.locator('.ol-strip-tip').waitFor();
    await capture('hover');
    await harbor.focus();
    await page.keyboard.press('ArrowDown');
    assert.ok(await page.locator(tile('garden-3')).evaluate(e => e.matches(':focus')));
    await verify('garden-3');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await verify('garden-2');
    assert.ok(await harbor.evaluate(e => e.matches(':focus')));
    await page.locator(tile('garden-8')).focus();
    assert.equal(await page.locator('.ol-strip-tip').textContent(), long);
    await capture('long');
    await page.keyboard.press('Space');
    await verify('garden-2', 'garden-8');
    await page.locator(tile('garden-3')).click();
    await verify('garden-3');
    await pager.scrollIntoViewIfNeeded();
    await capture('paging');
    await pager.click();
    await page.waitForFunction(() => document.querySelectorAll('#ol-topics-garden-3 a[data-topic-id^="school-"]').length === 25);
    result.paged = true;
    await capture('paged');
    await leave(() => page.reload());
    await ready();
    await verify('garden-3');
    await toggle('');
    assert.equal(await page.locator('.ol-strip').count(), 0);
    assert.deepEqual(await saved(), initial);
    assert.equal(await page.locator('#ol-topics-garden-3 .ol-topic-more').getAttribute('aria-expanded'), 'false');
    assert.deepEqual(await rows.evaluateAll(lis => lis.map(li => [li.dataset.workspaceId, li.hasAttribute('data-open')])),
      result.off.map(row => row.slice(0, 2)));
  } catch (error) {
    await capture('failure');
    console.log(result.errors);
    throw error;
  } finally {
    await leave(() => page.close());
    assert.deepEqual(result.errors, []);
  }
}

try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const size of [1, 9, 20]) {
    if (size > 1) await seed(size === 9 ? 1 : 9, size, agent, actor);
    if (size === 9) await colors(origin);
    for (const width of [1440, 390]) for (const look of ['black', 'paper']) for (const scheme of ['dark', 'light']) {
      if (process.env.SMOKE && (look === 'paper' || scheme === 'light')) continue;
      if (process.env.SMOKE && size !== 20) continue;
      await check(origin, size, width, look, scheme);
    }
  }
  if (!before) {
    // The phone's For you button appears only when something is waiting here.
    const body = 'Do we need the extra bulbs?';
    await control({ method: 'agent_message', whole_topic: true, topic_id: 'school-9', join: true,
      operation_id: 'local-question', body, post_args: { addressees: [actor], intent: 'ask',
        divergence_reason: 'Decide how many bulbs to order.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: body,
          options: ['Yes', 'No'], default: 'No', reason: null }] } } });
    for (const width of [1440, 390]) await check(origin, 20, width, 'black', 'dark', true);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(output, 'summary.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}

// Run from either checkout. --before captures the same isolated fixture on Live.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['rails.css', 'rail-drawer.mjs', 'outline-rail.mjs', 'soft-monograms.mjs',
  'in-place-navigation.mjs', 'for-you-window.mjs', 'pane-keys.mjs', 'look.css', ...(before ? [] : ['rail-for-you.mjs'])]);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [], sender = 'fixture-other-person';
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
let browser, origin, actor, sent = 0;
const trails = ['East pier', 'West shore', 'Trail maps', 'Park access', 'Boat house', 'Garden club', 'Team hours',
  'Bird counts', 'Pier lights', 'Bridge repairs', 'Tide gauge', 'Field walks'];
async function seed() {
  await control({ method: 'actor_name', actor_id: sender, name: 'Trail desk' });
  await control({ method: 'navigation_workspaces', workspaces: trails.map((title, i) => ({ id: 'park-' + i, title, team: [sender] })) });
  await control({ method: 'navigation_topics', topics: [50, 16, 3].flatMap((count, n) =>
    Array.from({ length: count }, (_, i) => ({ id: 'map-' + n + '-' + i, workspace_id: 'park-' + n,
      title: i ? 'Lake loop survey ' + i : trails[n], participants: [sender] }))) });
}
async function ask(topic, body) {
  const answer = await control({ method: 'agent_message', operation_id: 'trail-ask-' + ++sent,
    whole_topic: true, sender, topic_id: topic, body, post_args: {
      addressees: [actor], intent: 'ask', divergence_reason: 'Separate trail question ' + sent } });
  assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
}
async function check(width, height, on, look, count, route = 'topic=map-0-0') {
  const mobile = width < 1000;
  const key = [width, height, look, on ? 'on' : 'off', count, route.split('=')[0]].join('-');
  const result = { key, errors: [] };
  console.log(key);
  report.push(result);
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile,
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  page.setDefaultTimeout(7500);
  page.on('pageerror', error => result.errors.push(error.message));
  const shot = async label => { await frames(page); await page.screenshot({ path: join(out, key + '-' + label + '.png') }); };
  const rail = page.locator('#rail'), row = rail.locator('.ol-for-you'), strip = rail.locator('.ol-strip');
  const sheet = page.locator('#for-you-sheet[open]');
  const scroll = async y => { await rail.evaluate((el, y) => { el.scrollTop = y; }, y); await frames(page); };
  const top = () => rail.evaluate(el => el.scrollTop);
  const tally = async expected => {
    await page.waitForFunction(n => document.querySelector('#outline-only-waiting .n')?.textContent === String(n), expected);
    if (!before && mobile) await page.waitForFunction(n => {
      const row = document.querySelector('.ol-for-you');
      return n ? row?.querySelector('.ol-for-you-count').textContent === String(n) &&
        row.querySelector('.ol-for-you-preview').textContent.includes('Trail desk:') : row?.hasAttribute('data-empty');
    }, expected);
  };
  try {
    await page.addInitScript(({ on, look }) => {
      localStorage.setItem('theseus-one-outcome', on ? 'on' : '');
      localStorage.setItem('theseus-look', look);
    }, { on, look });
    await page.goto(origin + '/?' + route);
    await page.locator('body[data-ready=true]').waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.ol-outcome').length === 13 &&
      !document.documentElement.hasAttribute('data-rails-reading'));
    if (report.length === 1) result.build = await verifyPencilBuild(page, build);
    if (mobile) await page.locator('#rail-open').tap();
    await rail.waitFor();
    await tally(count);
    await scroll(0);
    await shot('rest');
    if (!mobile || before) {
      assert.equal(await row.count(), 0);
      assert.equal(await rail.locator('.ol-plus').count(), Number(on && !before));
      if (on) assert.equal(await rail.locator('.ol-outcome[data-open]>.ol-topics').first().evaluate(el => getComputedStyle(el).overflowY), 'auto');
      return;
    }
    assert.equal(await rail.locator('#outline>.ol-sums+.ol-for-you+.ol-heading').count(), 1);
    assert.equal(await strip.count(), Number(on));
    assert.equal(await row.getAttribute('aria-label').then(name => count ? name.startsWith('For you, ' + count + ': Trail desk, ') :
      name === 'For you, nothing needs you'), true);
    if (count === 5) {
      assert.ok(await row.locator('.ol-for-you-preview').evaluate(el => el.textContent.includes('Can you check the map?') &&
        el.scrollWidth > el.clientWidth && el.offsetHeight < 25));
      if (route.startsWith('topic')) assert.equal(await page.locator('#phone-for-you .for-you-chip-count').textContent(), '1');
    }
    if (count) {
      result.pill = await row.locator('.ol-for-you-count').evaluate(el => {
        const s = getComputedStyle(el);
        return [s.backgroundColor, s.color];
      });
      assert.deepEqual(result.pill, look === 'black' ? ['rgb(61, 52, 32)', 'rgb(240, 207, 142)'] :
        ['rgb(255, 244, 217)', 'rgb(128, 91, 25)']);
    }
    if (width === 390 && count === 5 && engine === 'chromium' && route.startsWith('topic')) {
      // Use actual touch input, including a swipe that starts on the strip.
      const client = await page.context().newCDPSession(page);
      for (const x of on ? [185, 28] : [185]) {
        await scroll(0);
        const touch = (type, y) => client.send('Input.dispatchTouchEvent', { type, touchPoints: y ? [{ x, y }] : [] });
        await touch('touchStart', 484);
        for (let y = 454; y >= 224; y -= 30) { await touch('touchMove', y); await frames(page); }
        await page.waitForTimeout(120);
        await touch('touchEnd');
        await rail.locator('.ol-for-you[data-stuck]').waitFor();
        assert.ok(await top() > 130);
      }
      await client.detach();
    }
    await scroll(240);
    await shot('scroll');
    result.scroll = await rail.evaluate(el => {
      const box = sel => el.querySelector(sel)?.getBoundingClientRect().toJSON();
      return { top: el.scrollTop, header: box('.ol-sums'), row: box('.ol-for-you'), close: box('#rail-close'),
        pill: box('.ol-for-you-count'), strip: box('.ol-strip'), list: box('.ol-list'), foot: box('.rail-foot') };
    });
    const r = result.scroll;
    assert.ok(r.header.bottom <= r.row.top && r.row.top < 30, JSON.stringify(r));
    assert.ok(await row.evaluate(el => el.hasAttribute('data-stuck')));
    if (count && r.close.width) assert.ok(r.pill.right <= r.close.left + 1);
    if (on) {
      assert.ok(r.strip.top >= r.row.bottom - 1);
      assert.equal(await rail.locator('.ol-outcome[data-open]>.ol-topics').first().evaluate(el => getComputedStyle(el).overflowY), 'visible');
      assert.equal(await strip.locator('button:last-child').getAttribute('aria-label'), 'New outcome');
    }
    const position = await top();
    for (const how of ['tap', 'Enter', 'Space']) {
      if (how === 'tap') await page.touchscreen.tap(r.row.x + 60, r.row.y + 24);
      else await page.keyboard.press(how);
      await sheet.waitFor();
      assert.equal(await rail.evaluate(el => el.classList.contains('open')), false);
      await sheet.locator('.for-you-scope-link').filter({ hasText: 'Only this outcome' }).waitFor();
      if (count) await page.waitForFunction(n => document.querySelector('#for-you-sheet-title')?.textContent === 'For you · ' + n, count);
      else await sheet.locator('.for-you-empty').filter({ hasText: 'Nothing needs you' }).waitFor();
      if (count === 5) {
        const groups = sheet.locator('.for-you-group:visible');
        if (route.startsWith('topic')) {
          await groups.filter({ hasText: /^Elsewhere · 4$/ }).waitFor();
          assert.deepEqual(await groups.allTextContents(), ['East pier · 1', 'Elsewhere · 4']);
        } else assert.equal(await groups.count(), 0);
      }
      if (how === 'tap') await shot('sheet');
      if (how === 'tap') await sheet.locator('.for-you-sheet-close').tap();
      else if (how === 'Enter') await page.keyboard.press('Escape');
      else await page.goBack();
      await page.waitForFunction(() => document.activeElement.matches('#rail.open .ol-for-you'));
      await frames(page);
      assert.ok(Math.abs(await top() - position) < 2, how + ': ' + await top() + ' vs ' + position);
    }
    if (count === 0) {
      assert.equal(await row.locator('.ol-for-you-count').isVisible(), false);
      await ask('map-0-0', 'Can we review the east pier?');
      await tally(1);
      assert.ok(Math.abs(await top() - position) < 2);
      await shot('arrived');
    }
    if (count === 5 && on && width === 390 && route.startsWith('topic')) {
      const tile = n => strip.locator('[aria-controls="ol-topics-park-' + n + '"]');
      for (const [id, size] of [[0, 50], [1, 16], [2, 3]]) {
        await tile(id).tap();
        const tree = rail.locator('#ol-topics-park-' + id);
        const links = tree.locator('a[data-topic-id^="map-"]');
        await links.first().waitFor();
        for (let pageIndex = 0; pageIndex < 4 && await links.count() < size; pageIndex++) {
          const loaded = await links.count();
          await tree.locator('.ol-core-more').tap();
          await links.nth(loaded).waitFor();
        }
        assert.equal(await links.count(), size);
        await scroll(100000);
        await strip.evaluate(el => { el.scrollTop = el.scrollHeight; });
        await frames(page);
        const end = await rail.evaluate(el => {
          const box = name => el.querySelector(name).getBoundingClientRect();
          return { gap: box('.rail-foot').top - box('.ol-plus').bottom, last: box('.rail-foot').bottom,
            height: el.clientHeight, first: box('.ol-strip').top, row: box('.ol-for-you').bottom };
        });
        (result.ends ??= {})[size] = end;
        assert.ok(end.gap >= 0 && end.last <= end.height + 1, JSON.stringify(end));
        await shot('end-' + size);
        await strip.evaluate(el => { el.scrollTop = 0; });
        await scroll(0);
      }
      await tile(0).click({ modifiers: ['Meta'] });
      await rail.locator('.ol-list[data-stacked]').waitFor();
      assert.equal(await rail.locator('.ol-list').evaluate(el => getComputedStyle(el).overflowY), 'visible');
      await scroll(240);
      await shot('stacked');
      await tile(0).tap();
      assert.equal(await rail.locator('.ol-list[data-stacked]').count(), 0);
      if (engine === 'chromium') {
        const client = await page.context().newCDPSession(page);
        const box = await tile(1).boundingBox();
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 20, y: box.y + 20 }] });
        await rail.locator('.ol-list[data-stacked]').waitFor();
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await client.detach();
        await frames(page);
        assert.equal(await strip.locator('[aria-pressed=true]').count(), 2);
        await tile(0).tap();
      }
    }
    await scroll(100000);
    await shot('end');
    if (on) {
      await strip.evaluate(el => { el.scrollTop = el.scrollHeight; });
      const plus = strip.locator('.ol-plus');
      await plus.tap();
      await page.locator('#outline-new-outcome-title:focus').waitFor();
      if (count === 99) {
        await page.keyboard.type('Nature study');
        await page.keyboard.press('Enter');
        await page.waitForURL(url => url.searchParams.has('workspace'));
        await page.locator('body[data-ready=true]').waitFor();
        await page.getByRole('heading', { name: 'Nature study', exact: true }).first().waitFor();
        await shot('created');
      } else await page.keyboard.press('Escape');
    }
    if (count === 5 && route.startsWith('workspace')) {
      await scroll(240);
      await page.touchscreen.tap(60, 35);
      const done = sheet.locator('.for-you-list-row').filter({ hasText: 'Can you check the map?' }).locator('.for-you-done');
      await done.tap();
      await page.waitForFunction(() => document.querySelector('#for-you-sheet-title')?.textContent === 'For you · 4');
      await sheet.locator('.for-you-sheet-close').tap();
      await tally(4);
      await row.locator('.ol-for-you-preview').filter({ hasText: 'Which trail 2?' }).waitFor();
      assert.equal(await top(), 240);
      await shot('done');
    }
    if (count === 5 && route.startsWith('topic') && !on && height === 844) {
      await scroll(240);
      await page.touchscreen.tap(r.row.x + 60, r.row.y + 24);
      const link = sheet.locator('a.for-you-dossier[href*="topic=map-1-"]:visible').first();
      await link.tap();
      await page.waitForURL(url => url.searchParams.get('topic')?.startsWith('map-1-'));
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await rail.evaluate(el => el.classList.contains('open')), false);
      await page.goBack();
      await page.waitForURL(url => url.searchParams.get('topic') === 'map-0-0');
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await sheet.count(), 0);
    }
    if (count === 5 && route.startsWith('topic') && on && width === 390) {
      await page.locator('#rail-close').tap();
      await page.locator('#phone-for-you').tap();
      await page.waitForFunction(() => document.querySelector('#for-you-sheet-title')?.textContent === 'For you · 1');
      assert.equal(await sheet.locator('.for-you-list-row:visible').count(), 1);
      await sheet.locator('.for-you-sheet-close').tap();
      assert.equal(await rail.evaluate(el => el.classList.contains('open')), false);
    }
  } catch (error) {
    await shot('error');
    console.log(await rail.evaluate(el => [el.querySelector('.ol-sums')?.innerText, el.querySelector('.ol-for-you')?.outerHTML.slice(0,170),
      document.querySelector('#for-you-sheet-title')?.textContent, document.activeElement.id, el.scrollTop]), result.errors);
    throw error;
  } finally {
    await page.close();
    assert.deepEqual(result.errors, []);
  }
}

try {
  ({ origin, actor } = await control({ method: 'ready' }));
  await seed();
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  await check(390, 844, true, 'black', 0);
  if (before) await ask('map-0-0', 'Can we review the east pier?');
  await check(390, 667, false, 'paper', 1);
  if (!before) {
    const ended = await control({ method: 'item_738_end', operation_id: 'keep-trail', state: 'archived' });
    assert.equal(ended.status, 'committed');
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(7500);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true] #outcome-kept:visible').waitFor();
    await page.locator('#rail-open').tap();
    await page.locator('.ol-for-you-count').filter({ hasText: /^1$/ }).waitFor();
    await page.locator('.ol-for-you').tap();
    await page.locator('#for-you-sheet[open] .for-you-list-row').filter({ hasText: 'Can we review the east pier?' }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#rail.open .ol-for-you:focus').waitFor();
    const place = () => page.evaluate(() => history.state.aimPlace);
    async function follow(selector, from) {
      const start = await place();
      await page.locator('.ol-for-you').tap();
      await page.locator('#for-you-sheet[open] ' + selector).first().tap();
      await page.waitForURL(url => url.searchParams.get('topic') === 'map-0-0');
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await place(), start + 1, 'following a link consumes the drawer step');
      await page.goBack();
      await page.waitForURL(url => url.searchParams.get(from[0]) === from[1]);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await place(), start);
      assert.equal(await page.locator('#for-you-sheet[open]').count(), 0);
    }
    await follow('a.for-you-dossier:visible', ['topic', 't1']);
    await page.goto(origin + '/?workspace=w1');
    await page.locator('body[data-ready=true] #rail-open').tap();
    await follow('.for-you-list-row button:text-is("Reply…")', ['workspace', 'w1']);
    await page.close();
    const reopened = await control({ method: 'item_738_end', operation_id: 'reopen-trail', state: 'open' });
    assert.equal(reopened.status, 'committed');
    console.log('Can reach waits elsewhere from a kept topic');
  }
  for (let i = 0; i < 4; i++) await ask('map-1-' + i, i === 3 ? 'Can you check the map? ' + 'W'.repeat(278) : 'Which trail ' + i + '?');
  await check(900, 667, true, 'paper', 5);
  for (const height of [844, 667]) for (const on of [true, false]) for (const look of ['black', 'paper']) {
    await check(390, height, on, look, 5);
  }
  for (const on of [true, false]) await check(1280, 900, on, 'black', 5);
  await check(390, 844, true, 'paper', 5, 'workspace=park-0');
  for (let n = before ? 5 : 4; n < 99; n++) await ask('map-1-' + n % 16, 'Please check trail station ' + n);
  await check(390, 667, true, 'black', 99);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'summary.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}

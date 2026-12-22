// Run this driver from the control (--before) and the candidate with OUT and chromium|webkit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['rails.css', 'rail-dense.css', 'look.css']);
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const close = (value, target) => assert.ok(Math.abs(value - target) < .1, value + ' vs ' + target);
await mkdir(out, { recursive: true });

async function seed(control) {
  const { origin, token, instance_id, agent, actor } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority, steady_dossier_order: order } = await api.bootstrap();
  if (!order.enabled) {
    const { authority_id, authority_epoch } = authority;
    const receipt = await api.command({ v: 1, instance_id, operation_id: 'titles-order', kind: 'dossier_order.set',
      target: {}, args: { enabled: true }, expected: { authority: { authority_id, authority_epoch }, order_revision: order.revision } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  const topic_id = 'trails';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Coastal trail survey' }] });
  let serial = 0;
  const commit = async request => {
    const receipt = await control({ ...request, operation_id: 'titles-' + ++serial });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const post = (body, options) => commit({ method: 'agent_message', topic_id, sender: actor, source: 'topic',
    read: true, join: true, body, divergence_reason: 'Separate trail record.', ...options });
  const trail = 'The trail follows the shoreline past the lighthouse, through the meadow and back to the pier.';
  const current = await post('**Survey notes**\n\n' + Array(24).fill(trail).join('\n\n'));
  await post('North gate inspection');
  const waiting = await post('Trail access and parking at the old lighthouse');
  await commit({ method: 'stack_act', sender: actor, message_id: waiting, kind: 'stack.cover',
    args: { nature: 'Decision', waiting: [{ text: 'Choose a trail', default: 'Upper trail' }] } });
  const fresh = await post('Revised path to the visitor center', { sender: agent, read: false, addressees: [actor] });
  await commit({ method: 'stack_act', sender: actor, message_id: fresh, kind: 'stack.cover',
    args: { nature: 'Build', stands: 'Review the revised route.' } });
  await post('Tide tables');
  const [mark] = await control({ method: 'mark', message_ids: [fresh], marked: true, operation_id: 'trails-new' });
  assert.ok(mark.marked);
  return { origin, current, waiting, fresh, topic_id };
}

// Exercise a continuous contact in Chromium. WebKit exposes taps and hit testing.
async function touchDrag(page, rows) {
  const point = async n => {
    const folder = rows.nth(n).locator('.open-dossier-folder');
    const box = await folder.boundingBox();
    assert.ok(box?.width >= 14 && box.height > 0);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    assert.ok(await folder.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)) &&
      getComputedStyle(el).touchAction === 'none', { x, y }));
    return { x, y };
  };
  const from = await point(0), into = await point(1);
  if (engine === 'webkit') return 'hit-tested';
  const session = await page.context().newCDPSession(page);
  const send = (type, p) => session.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
  try {
    await send('touchStart', from);
    for (let n = 1; n <= 6; n++) await send('touchMove', { x: from.x, y: from.y + (into.y - from.y) * n / 6 });
    await rows.nth(1).and(page.locator('[data-join-target]')).waitFor();
    await send('touchCancel');
    await page.locator('[data-join-target]').waitFor({ state: 'detached' });
    return 'dragged and cancelled';
  } finally { await session.detach(); }
}

async function check(browser, width, look, spacing) {
  const phone = width === 390, key = [width, look, spacing].join('-');
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const result = { key, engine, before, errors: [] };
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, reducedMotion: 'reduce',
    isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light' });
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(30000);
  page.on('pageerror', error => result.errors.push(error.message));
  const rail = page.locator('#things');
  const row = id => rail.locator('button[data-open-dossier="' + id + '"]');
  const shot = async name => {
    await frames(page);
    return page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  };
  try {
    const { origin, current, waiting, fresh, topic_id } = await seed(control);
    await page.addInitScript(({ look, spacing }) => {
      localStorage.setItem('theseus-look', look);
      if (spacing === 'dragged') localStorage.setItem('theseus-rail-width', '330');
      else localStorage.setItem('theseus-rail-spacing', spacing);
    }, { look, spacing });
    await page.goto(origin + '/?topic=' + topic_id + '&message=' + current + '&land=dossier');
    await page.locator('body[data-ready=true]').waitFor();
    result.build = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    // The rail can show the selection before the deep link reveals the
    // message. Wait for that focus and scroll before taking the rest frame.
    await page.locator('#messages :focus').waitFor();
    await page.evaluate(async () => { await document.fonts.ready; document.activeElement.blur(); });
    await frames(page);
    if (phone) await page.locator('#things-open').tap();
    const pill = row(waiting).locator('..').locator('.open-dossier-unread-action:not([hidden]) [data-signal=waiting]');
    await pill.waitFor();
    await row(fresh).locator('[data-state=new]').waitFor({ state: 'attached' });
    if (!phone) {
      await row(current).and(page.locator('[aria-current=true]')).waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForFunction(() => scrollY === 0 && !document.querySelector('.topic-header-bar[data-pinned]'));
    }
    await shot('rail');
    const metrics = () => rail.evaluate((el, { waiting, fresh }) => {
      const main = document.getElementById('main');
      const item = id => el.querySelector('[data-open-dossier="' + id + '"]');
      const shelf = el.querySelector('.things-sec[data-key=dossiers]');
      const grid = getComputedStyle(el.parentElement).gridTemplateColumns.split(' ').map(parseFloat);
      const caption = item(fresh).querySelector('.open-dossier-caption');
      const pip = getComputedStyle(caption, '::before');
      const box = caption.getBoundingClientRect();
      const label = caption.querySelector('.open-dossier-title').getBoundingClientRect();
      const badge = item(waiting).parentElement.querySelector('[data-signal=waiting]');
      const title = item(waiting).querySelector('.open-dossier-title');
      const mark = item(fresh).querySelector('.open-dossier-mark');
      // A Range can report clipped bounds in WebKit. Measure the fixture's
      // prefix and ellipsis outside layout, inheriting the actual title font.
      const room = title.getBoundingClientRect().width;
      const text = title.textContent;
      const copy = document.createElement('span');
      copy.style.cssText = 'position:fixed;visibility:hidden;width:max-content;white-space:pre';
      title.append(copy);
      let capacity = text.length;
      while (capacity > 0) {
        copy.textContent = text.slice(0, capacity) + (capacity < text.length ? '…' : '');
        if (copy.getBoundingClientRect().width <= room) break;
        capacity--;
      }
      copy.remove();
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;background:var(--highlight);color:var(--row-current)';
      shelf.append(probe);
      const { backgroundColor: gold, color: selected } = getComputedStyle(probe);
      probe.style.color = 'var(--ink)';
      const ink = getComputedStyle(probe).color;
      probe.remove();
      return { gold, selected, scrollY, grid, rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
        seam: main.getBoundingClientRect().right - el.getBoundingClientRect().x,
        fills: [main, el].map(node => getComputedStyle(node).backgroundColor),
        overflow: el.scrollWidth - el.clientWidth, wall: [getComputedStyle(shelf).marginLeft, getComputedStyle(shelf).paddingLeft].map(parseFloat),
        mark: getComputedStyle(mark).display, weight: getComputedStyle(item(fresh).querySelector('.open-dossier-title')).fontWeight,
        pip: [pip.content, pip.width, pip.height, pip.backgroundColor],
        ink, dot: getComputedStyle(item(fresh).parentElement.querySelector('[data-signal=new]')).display,
        pipX: box.x + parseFloat(pip.left) - shelf.getBoundingClientRect().x,
        pipY: box.y + parseFloat(pip.top) + 4 - (label.y + label.height / 2),
        detail: item(fresh).querySelector('.open-dossier-detail').getBoundingClientRect().height,
        pill: [badge.textContent, getComputedStyle(badge).backgroundColor],
        room, capacity, clipped: title.scrollWidth > title.clientWidth,
        gap: badge.getBoundingClientRect().left - title.getBoundingClientRect().right };
    }, { waiting, fresh });
    const rest = result.rest = await metrics();
    assert.equal(rest.overflow, 0);
    assert.ok(rest.gap >= 0 && rest.pill[0] === '1');
    assert.equal(rest.pill[1], rest.gold);
    assert.notEqual(rest.pill[1], 'rgba(0, 0, 0, 0)');
    if (phone) {
      assert.equal(rest.mark, 'flex');
      result.touch = await touchDrag(page, rail.locator('button[data-open-dossier]'));
    } else {
      close(rest.grid[2], (before ? 18 : 20.2) * rest.rem);
      close(rest.grid[0], { regular: 280, compact: 264, roomy: 288, dragged: 330 }[spacing]);
      close(rest.wall[0], (before ? .55 : .3) * rest.rem);
      close(rest.wall[1], (before ? .55 : .25) * rest.rem);
      assert.equal(rest.mark, before ? 'flex' : 'none');
      assert.ok(before ? rest.room < 190 : rest.room >= 207, String(rest.room));
      assert.ok(rest.clipped);
      assert.ok(before ? rest.capacity < 30 : rest.capacity >= 31, String(rest.capacity));
      if (!before) {
        assert.deepEqual(rest.pip.slice(0, 3), ['""', '4px', '8px']);
        assert.equal(rest.pip[3], rest.ink);
        assert.equal(rest.dot, 'none');
        assert.ok(rest.detail > 0);
        // Agent posts receive a cover automatically. Exercise the same button
        // without a detail line too, then restore it for the click check.
        result.targets = await row(fresh).evaluate(button => {
          const action = button.parentElement.querySelector('.open-dossier-unread-action:not([hidden])');
          const detail = button.querySelector('.open-dossier-detail');
          const measure = () => ({ bounds: button.getBoundingClientRect().toJSON(), action: action.getBoundingClientRect().toJSON() });
          const full = measure();
          detail.hidden = true;
          try { return [measure(), full]; }
          finally { detail.hidden = false; }
        });
        assert.ok(result.targets[0].bounds.height < 2.75 * rest.rem);
        for (const { bounds, action } of result.targets) {
          close(action.y, bounds.y);
          close(action.height, bounds.height);
        }
        close(rest.pipX, 0);
        close(rest.pipY, 0);
        assert.equal(rest.weight, '600');
      }
      if (width === 1512) {
        await rail.locator('.things-sec[data-key=dossiers]').screenshot({ path: join(out, key + '-shelf.png') });
      }
      assert.equal(rest.scrollY, 0);
      result.selected = await row(current).evaluate(button => getComputedStyle(button).backgroundColor);
      assert.equal(result.selected, rest.selected);
      assert.notEqual(result.selected, 'rgba(0, 0, 0, 0)');
      await page.evaluate(() => window.scrollBy(0, 260));
      await page.locator('.topic-header-bar[data-pinned]').waitFor();
      await shot('scrolled');
      result.scrolled = await metrics();
      assert.ok(result.scrolled.scrollY > 0);
      for (const view of [rest, result.scrolled]) {
        assert.equal(view.seam, 0);
        assert.equal(view.fills[0], view.fills[1]);
      }
      if (!before) {
        const edge = await rail.locator('.things-sec[data-key=dossiers]').boundingBox();
        const title = await row(fresh).locator('.open-dossier-title').boundingBox();
        const point = { x: edge.x + 2, y: title.y + title.height / 2 };
        result.hit = await page.evaluate(p =>
          document.elementFromPoint(p.x, p.y)?.closest('button')?.dataset.openDossierUnread, point);
        assert.equal(result.hit, fresh);
        await page.mouse.click(point.x, point.y);
        await row(fresh).and(page.locator('[aria-current=true]')).waitFor();
      }
      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      await page.locator('body[data-topic-knowledge]').waitFor();
      assert.ok(!await rail.isVisible());
      assert.equal(await page.locator('.workspace-layout').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 2);
    }
    assert.deepEqual(result.errors, []);
    console.log(engine, key, rest.room, result.touch ?? result.scrolled.seam);
  } catch (error) {
    result.failure = error.stack;
    await shot('failure').catch(() => {});
    console.error(key, result.rest);
    throw error;
  } finally {
    await page.close();
    fixture.stdin.end();
    result.exit = await exit;
    await writeFile(join(out, key + '.json'), JSON.stringify(result, null, 2));
    assert.equal(result.exit.code, 0, errors());
  }
}

const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [1440, 1512, 390]) for (const look of ['black', 'paper']) {
    for (const spacing of width === 1440 ? ['regular', 'compact', 'roomy', 'dragged'] : ['regular']) {
      if (flags.includes('--preview') ? width === 1512 :
        !flags.includes('--quick') || (spacing === 'regular' && width !== 1512 && look === 'black'))
        await check(browser, width, look, spacing);
    }
  }
} finally { await browser.close(); }

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [dir, ...modes] = process.argv.slice(2);
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(dir, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
const results = [];
let page;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const mode of modes.length ? modes : ['archive', 'kept', 'wheel', 'closed', 'narrow', 'phone', 'reduced']) {
    const phone = mode === 'phone', narrow = mode === 'narrow', reduced = mode === 'reduced';
    const kept = mode === 'kept', closed = mode === 'closed', wheel = mode === 'wheel';
    const width = phone ? 390 : narrow ? 1024 : 1280;
    const topic_id = 'fixture-714-' + mode;
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Dossier swipe' }] });
    const commit = async (method, operation_id, rest) => {
      const receipt = await control({ method, topic_id, operation_id: '714-' + mode + '-' + operation_id, ...rest });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const { message_id: root } = await commit('agent_message', 'post', {
      sender: agent, source: 'topic', join: true, read: true,
      divergence_reason: 'Independent motion fixture.', body: 'Log of the creek crossing.',
    });
    await commit('stack_act', 'name', { sender: actor, kind: 'stack.name', message_id: root, args: { name: 'Creek report' } });
    if (kept) await commit('stack_act', 'star', { sender: actor, kind: 'message.star', message_id: root, args: { starred: true } });
    const note = 'fixture-714-note';
    if (closed) await commit('agent_page', 'note', { item_id: note, title: 'Creek notebook', body: 'The topic stays beside this page.' });
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 910 },
      hasTouch: phone, isMobile: phone, colorScheme: 'dark', reducedMotion: reduced ? 'reduce' : 'no-preference' });
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(origin + '/?topic=' + topic_id + (closed ? '&page=' + note : ''));
    await page.locator('body[data-ready=true]').waitFor();
    const rail = page.locator('#things');
    if (closed) {
      const notebook = page.locator('#notebook-sheet-dialog[open]');
      await notebook.waitFor();
      if (!await notebook.evaluate(node => node.classList.contains('notebook-docked'))) {
        await notebook.getByRole('button', { name: 'Side by side', exact: true }).click();
      }
      await page.getByRole('tab', { name: 'Feed', exact: true }).click();
      await rail.waitFor({ state: 'hidden' });
    }
    const section = page.locator('#messages > .reply-stack[data-dossier="' + root + '"]');
    const tab = section.locator('.stack-head-card > .stack-head');
    if (closed) {
      const name = tab.locator('.stack-name');
      await name.focus();
      assert.equal(await name.evaluate(node => node === document.activeElement), true);
    }
    await tab.scrollIntoViewIfNeeded();
    const start = await tab.boundingBox();
    const input = await context.newCDPSession(page);
    const x = Math.round(start.x + (phone ? 20 : Math.min(123, start.width * .7)));
    const y = Math.round(start.y + (phone ? 12 : start.height * .7));
    if (!phone) await page.mouse.move(x, y);
    await page.evaluate(root => {
      const capture = window.dossierMotion = { release: null, frames: [], animations: [], wheels: [] };
      const box = node => {
        if (!node?.getClientRects().length) return null;
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      };
      const around = '#messages > .reply-stack[data-dossier="' + root + '"]';
      const replica = '#archive-shelf .shelf-dossier[data-id="' + root + '"]';
      const row = '#things [data-open-dossier="' + root + '"]';
      const original = Element.prototype.animate;
      Element.prototype.animate = function (frames, settings) {
        if (this.matches('.feed-dossier-swipe-band, .feed-dossier-swipe-flight .reply-stack, .shelf-ghost') ||
            this.matches(replica + ', ' + row + ', .shelf-dossier, [data-open-dossier]')) {
          capture.animations.push({ classes: this.className, ms: performance.now(), frames, settings, box: box(this), overflow: getComputedStyle(this).overflow,
            id: this.dataset.openDossier ?? this.dataset.id ?? this.dataset.dossier });
        }
        return original.call(this, frames, settings);
      };
      document.addEventListener('wheel', event => {
        capture.wheels.push({ x: event.deltaX, at: event.target?.outerHTML.slice(0, 280), active: document.activeElement?.id });
        if (event.isTrusted && (event.deltaX === -42 || event.deltaX === -100)) capture.release = performance.now();
      }, { capture: true });
      document.addEventListener('touchend', event => {
        if (event.isTrusted) capture.release = performance.now();
      }, { capture: true });
      const frame = now => {
        const band = document.querySelector('.feed-dossier-swipe-band');
        const flight = document.querySelector('.feed-dossier-swipe-flight > .reply-stack, .shelf-ghost');
        const target = document.querySelector(replica + ', ' + row);
        capture.frames.push({ now, band: band ? Number(getComputedStyle(band).opacity) : null, flight: box(flight),
          tab: box((flight ?? document.querySelector(around))?.querySelector('.stack-head-card > .stack-head')),
          rail: box(document.querySelector('#things')), target: box(target) });
        if (capture.frames.length < 230) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, root);
    let screencast = false;
    const screenshots = [];
    if (process.env.AIM_SWIPE_FRAMES === '1') {
      input.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
        void input.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
        screenshots.push({ data, ms: metadata.timestamp });
      });
      await input.send('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: width, maxHeight: 910, everyNthFrame: 1 });
      screencast = true;
    }
    const command = page.waitForRequest(request => request.url().endsWith('/api/command') &&
      request.postDataJSON()?.kind === 'stack.aside').then(value => ({ value }), error => ({ error }));
    if (!kept && !phone) await page.keyboard.down('Meta');
    if (phone) {
      const touch = (type, dx) => input.send('Input.dispatchTouchEvent', {
        type, modifiers: 4, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }],
      });
      await touch('touchStart', 0);
      await touch('touchMove', 26);
      await touch('touchMove', 63);
      await touch('touchMove', 100);
      await touch('touchEnd', 100);
    } else if (wheel) await page.mouse.wheel(-100, 0);
    else {
      await page.mouse.wheel(-29, 0);
      await page.mouse.wheel(-29, 0);
      await page.mouse.wheel(-42, 0);
    }
    if (!kept && !phone) await page.keyboard.up('Meta');
    const { value, error } = await command;
    assert.ok(value, error?.message);
    assert.equal(value.postDataJSON().args.keep === true, kept);
    const response = await value.response();
    assert.equal((await response.json()).status, 'committed');
    await page.waitForFunction(() => {
      const trace = window.dossierMotion;
      return trace.release !== null && trace.frames.at(-1)?.now - trace.release >= 720;
    });
    if (screencast) {
      await input.send('Page.stopScreencast');
      const frames = dir + '/' + mode + '-frames';
      await mkdir(frames, { recursive: true });
      await Promise.all(screenshots.map(({ data }, index) => writeFile(frames + '/frame-' + String(index).padStart(4, '0') + '.jpg', Buffer.from(data, 'base64'))));
      await writeFile(frames + '/clock.json', JSON.stringify(screenshots.map(({ ms }) => ms)));
    }
    const observed = await page.evaluate(() => window.dossierMotion);
    const final = observed.frames.filter(frame => frame.now >= observed.release);
    const band = final.filter(frame => frame.band !== null && frame.band > 0.01);
    const flight = final.filter(frame => frame.flight);
    const summary = { mode, width, motions: observed.animations.map(({ classes, settings }) => ({ classes, settings })),
      bandVisibleUntil: band.length ? Math.round(band.at(-1).now - observed.release) : null,
      beganAt: flight[0]?.tab ?? null, endedAt: flight.at(-1)?.flight ?? null, target: final.at(-1)?.target ?? null, pageErrors };
    results.push(summary);
    await writeFile(dir + '/' + mode + '.json', JSON.stringify({ ...summary, ...observed }, null, 2));
    assert.deepEqual(pageErrors, []);
    const fade = observed.animations.find(shot => shot.classes.includes('feed-dossier-swipe-band') && shot.ms >= observed.release);
    const land = observed.animations.find(shot => shot.classes.includes('shelf-ghost'));
    const slide = observed.animations.find(shot => shot.frames.some?.(frame => frame.translate));
    if (reduced) {
      assert.equal(fade, undefined);
      assert.equal(land, undefined);
      assert.equal(slide, undefined);
    } else {
      assert.ok(fade && !fade.settings.delay && fade.settings.duration === 100, 'the swipe band fades on release');
      assert.ok(summary.bandVisibleUntil === null || summary.bandVisibleUntil <= 120, JSON.stringify(summary));
      if (phone || narrow || closed) {
        assert.equal(land, undefined, 'there is no rail flight when the rail is away');
        assert.ok(slide && summary.endedAt.x >= width - 5, 'the dossier slides off the viewport');
      } else {
        assert.ok(land && land.settings.duration === 440, 'the dossier uses the Archive button’s flight');
        assert.equal(slide, undefined, 'the rail flight does not slide offscreen');
        assert.equal(land.frames[0]['--feed-swipe-x'], '100px', 'the moving copy starts at the released tab');
        assert.equal(land.overflow, 'visible', 'the tab above the dossier stays visible in the flight');
        const landingPulse = observed.animations.find(shot => shot.id === root && shot.settings.duration === 220);
        assert.ok(landingPulse, 'the matching destination pulses after landing');
        assert.equal(landingPulse.classes.includes('shelf-dossier'), !kept);
        for (const edge of ['x', 'y', 'height', 'width']) {
          assert.ok(Math.abs(summary.endedAt[edge] - summary.target[edge]) < 8,
            'the flight finishes at the rail row or shelf replica: ' + edge);
        }
      }
    }
    await page.screenshot({ path: dir + '/' + mode + '-after.png' });
    await context.close();
    console.log(JSON.stringify(summary));
  }
} catch (error) {
  await page?.screenshot({ path: dir + '/failure.png' }).catch(() => {});
  await writeFile(dir + '/failure.json', JSON.stringify(await page?.evaluate(() => window.dossierMotion).catch(() => null) ?? null, null, 2));
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(dir + '/report.json', JSON.stringify({ results, fixtureExit, errors: errors() }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}

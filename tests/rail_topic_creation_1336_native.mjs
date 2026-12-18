import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const out = process.argv[2], engine = process.env.AIM_ENGINE ?? 'chromium';
await mkdir(out, { recursive: true });
const browsers = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, cases: [], errors: [] };
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const address = 't-' + 'a'.repeat(32);
let browser, page;
// Inputs expose no DOM Range for their value. Isolate the glyphs by
// color only while sampling. Use the same background behind both titles
// so blended edge pixels cross the threshold at the same ink coverage.
async function ink(locator) {
  const rect = await locator.boundingBox();
  const clip = { x: Math.floor(rect.x), y: Math.floor(rect.y), width: 116, height: Math.ceil(rect.height) };
  const bytes = await page.screenshot({ clip, caret: 'hide',
    style: '#outline .rail-topic-line input, #outline .topic-rail-title { -webkit-text-fill-color: #f0f !important; background-color: #000 !important; }' });
  const offset = await page.evaluate(async encoded => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + encoded;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    for (let i = 0; i < data.length; i += 4) {
      if (Math.min(data[i], data[i + 2]) - data[i + 1] > 75) return Math.floor(i / 4 / image.width);
    }
    throw Error('No title pixels in the sampled row');
  }, bytes.toString('base64'));
  return clip.y + offset;
}
try {
  const { origin, actor } = await control({ method: 'ready' });
  (await control({ method: 'navigation_workspaces', workspaces: Array.from({ length: 16 },
    (_, i) => ({ id: 'z-scroll-' + i, title: 'Another outcome ' + i, team: [] })) })).forEach(committed);
  const topics = Array.from({ length: 13 }, (_, i) => ({ id: 'sibling-' + i, title: 'Earlier topic ' + i }));
  topics.push({ id: address, title: 'Another topic' });
  (await control({ method: 'navigation_topics', topics })).forEach(committed);
  const { folder } = committed(await control({ method: 'folder', kind: 'folder.create',
    args: { name: 'Ordered' }, target: { workspace_id: 'w1' }, operation_id: '1336-folder' }));
  const siblings = ['sibling-1', 'sibling-2'];
  committed(await control({ method: 'folder', kind: 'folder.place', operation_id: '1336-file',
    target: { workspace_id: 'w1' }, args: { topic_ids: siblings, dest: folder.id, mode: 'move' } }));
  await control({ method: 'order_as', workspace_id: 'w1', folder_id: folder.id,
    operation_id: '1336-order', entries: siblings.map(id => ({ kind: 'topic', id })) });
  browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const row = id => page.locator(`#outline a[data-topic-id="${id}"]`);
  const editor = pageId => page.locator('#ol-new-topic-' + pageId);
  const release = () => page.evaluate(() => window.releaseList());
  for (const density of ['compact', 'regular', 'roomy']) {
    page = await browser.newPage({ viewport: { width: 1280, height: 680 } });
    page.on('pageerror', error => report.errors.push(error.message));
    page.setDefaultTimeout(8000);
    await page.addInitScript(spacing => {
      localStorage.setItem('theseus-rail-spacing', spacing);
      // Hold a real list response, with its old title and order, across the
      // arrival and the reader's next choice. Keep all commands unmodified.
      const request = window.fetch;
      window.fetch = async (url, opts) => {
        const trace = window.measuring;
        if (!trace || !opts?.body || typeof opts.body !== 'string') return request(url, opts);
        const { name, kind, args } = JSON.parse(opts.body);
        if (kind === 'opening.save') trace.id = args.topic_id;
        if (kind === 'opening.publish') {
          trace.publishing = true;
          const result = await request(url, opts);
          trace.publish = performance.now() - trace.start;
          return result;
        }
        if (trace.publishing && name === 'workspace_topics' && !trace.held && args.workspace_id === 'w1' &&
            (args.folder_id ?? null) === trace.folder) {
          const result = await request(url, opts);
          if (!trace.held) {
            trace.held = performance.now() - trace.start;
            await new Promise(resolve => { window.releaseList = resolve; });
            trace.released = performance.now() - trace.start;
          }
          return result;
        }
        if (name && args?.topic_id === trace.id) trace.reads.push(name);
        return request(url, opts);
      };
    }, density);
    await page.goto(origin + '/?topic=' + address);
    await ready();
    const disclosure = page.locator('#outline [data-workspace-id=w1] .ol-disclosure').first();
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
    const folderBox = page.locator(`#outline .ol-folder[data-folder-id="${folder.id}"]`);
    const name = folderBox.locator(':scope > .ol-folder-name');
    if (await name.getAttribute('aria-expanded') === 'false') await name.click();
    await row(siblings[0]).waitFor();
    for (const filed of [false, true]) {
      const level = filed ? folder.id : 'w1', pencil = page.locator('#ol-pencil-' + level);
      const title = (filed ? 'Inside ' : 'New ') + density;
      const box = editor(level), trial = { density, filed, title };
      report.cases.push(trial);
      if (filed) {
        if (density === 'regular' && await name.getAttribute('aria-expanded') === 'true') await name.click();
        await name.hover();
      }
      const lowerRail = () => disclosure.evaluate(el => {
        const outcome = el.closest('.ol-outcome');
        const more = outcome.querySelector('.ol-topic-more');
        const next = outcome.nextElementSibling;
        assertVisible(more); assertVisible(next);
        function assertVisible(row) {
          if (!row?.getClientRects().length) throw Error('Missing lower rail reference');
        }
        return [more.offsetTop, next.offsetTop];
      });
      const beforePencil = await lowerRail();
      await pencil.click();
      if (filed) assert.equal(await name.getAttribute('aria-expanded'), 'true');
      await box.fill(title);
      if (!filed) assert.deepEqual(await lowerRail(), beforePencil, 'the pencil uses one of seven rows');
      await page.locator('#rail').evaluate(rail => { rail.scrollTop = 42; });
      trial.inputInk = await ink(box);
      await page.screenshot({ path: out + '/' + level + '-' + density + '-input.png' });
      await box.evaluate((input, { title, folder }) => {
        const rail = document.getElementById('rail');
        const parent = input.closest(folder ? '.ol-folder' : '.ol-outcome');
        const host = parent.querySelector(folder ? '.ol-folder-children' : '.ol-topic-list');
        const neighbor = host.firstElementChild;
        const outcome = input.closest('.ol-outcome'), more = outcome.querySelector('.ol-topic-more');
        const following = outcome.nextElementSibling;
        const moreY = more.getBoundingClientRect().top, followingY = following.getBoundingClientRect().top;
        const trace = window.measuring = {
          start: performance.now(), title, folder, reads: [], frames: 0, missing: 0, duplicates: 0,
          shift: 0, bounce: 0, resize: 0, scroll: 0, foldShift: 0, outcomeShift: 0, stages: {},
        };
        const first = input.getBoundingClientRect(), style = getComputedStyle(input);
        const x = Math.round(first.x + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft));
        const y = first.y, next = neighbor.getBoundingClientRect().y, scroll = rail.scrollTop;
        trace.initialScroll = scroll;
        input.addEventListener('keydown', () => {
          const status = input.parentElement.querySelector('.one-line-state');
          const bounds = status.getBoundingClientRect();
          trace.inline = status.textContent === 'Starting…' && bounds.width > 0 &&
            bounds.top >= y && bounds.bottom <= first.bottom && Math.abs(bounds.right - first.right) < 1;
        }, { once: true });
        const sample = () => {
          const now = performance.now() - trace.start;
          const links = trace.id ? [...document.querySelectorAll(`#outline a[data-topic-id="${trace.id}"]`)] : [];
          const link = links.find(el => el.getClientRects().length);
          const field = input.isConnected && input.getClientRects().length ? input : null;
          const pending = parent.querySelector('.rail-topic-pending');
          const shown = [field, pending, ...links].filter(el => el?.getClientRects().length);
          if (shown.length > 1) trace.duplicates++;
          if (!shown.length) trace.missing++;
          const heading = document.getElementById('topic-title')?.textContent;
          if (trace.id && new URL(location.href).searchParams.get('topic') === trace.id) trace.navigation ??= now;
          if (heading === title) {
            trace.heading ??= now;
            if (document.body.dataset.ready === 'true' && !location.hash) trace.ready ??= now;
          }
          if (link?.getClientRects().length) trace.rail ??= now;
          if (link?.getAttribute('aria-current') === 'page') trace.highlight ??= now;
          const current = shown[0];
          if (current) {
            const text = current.querySelector('.topic-rail-title') ?? current;
            const rect = current.getBoundingClientRect(), css = getComputedStyle(text);
            const left = Math.round(text.getBoundingClientRect().x + parseFloat(css.borderLeftWidth) + parseFloat(css.paddingLeft));
            const state = current === link ? 'link' : input.getAttribute('aria-busy') ? 'busy' : 'input';
            trace.stages[state] ??= [left, rect.y, rect.height, css.fontSize];
            trace.shift = Math.max(trace.shift, Math.abs(rect.y - y), Math.abs(left - x));
            trace.resize = Math.max(trace.resize, Math.abs(rect.height - first.height));
          }
          trace.scroll = Math.max(trace.scroll, Math.abs(rail.scrollTop - scroll));
          trace.bounce = Math.max(trace.bounce, Math.abs(neighbor.getBoundingClientRect().y - next));
          trace.foldShift = Math.max(trace.foldShift, Math.abs(more.getBoundingClientRect().top - moreY));
          trace.outcomeShift = Math.max(trace.outcomeShift, Math.abs(following.getBoundingClientRect().top - followingY));
          trace.frames++;
          window.tracing = requestAnimationFrame(sample);
        };
        sample();
      }, { title, folder: filed ? folder.id : null });
      await box.press('Enter');
      await page.waitForFunction(() => window.measuring.held && window.measuring.ready && window.measuring.highlight);
      const id = await page.evaluate(() => window.measuring.id);
      await row(id).waitFor();
      trial.linkInk = await ink(row(id));
      await page.getByRole('heading', { name: 'Pick who works here', exact: true }).waitFor();
      await page.screenshot({ path: out + '/' + level + '-' + density + '-open.png' });
      if (!filed) {
        await page.locator('#topic-title').click();
        const rename = page.locator('#topic-rename');
        await rename.fill(title + ' edited');
        await rename.press('Enter');
        await page.waitForFunction(title => document.getElementById('topic-title').textContent === title, title + ' edited');
        await row(id).getByText(title + ' edited', { exact: true }).waitFor();
      }
      await page.waitForFunction(() => performance.now() - window.measuring.start >= window.measuring.held + 800);
      if (density === 'compact') {
        await release();
        await page.waitForTimeout(350);
      }
      await page.evaluate(() => cancelAnimationFrame(window.tracing));
      if (filed) {
        await name.hover();
        await pencil.click();
        await box.fill('Another name');
      } else {
        await row(address).click();
        await page.waitForURL(url => url.searchParams.get('topic') === address);
        await ready();
      }
      if (density !== 'compact') await release();
      await page.waitForFunction(() => window.measuring.released);
      await page.waitForTimeout(300);
      Object.assign(trial, await page.evaluate(() => { const t = window.measuring; window.measuring = null; return t; }));
      if (filed) {
        assert.equal(await box.inputValue(), 'Another name');
        assert.ok(await box.evaluate(el => el === document.activeElement));
        await box.fill(''); await box.press('Escape');
        assert.deepEqual(await folderBox.locator('a[data-topic-id]').evaluateAll(rows => rows.slice(0, 3).map(r => r.dataset.topicId)),
          [id, ...siblings]);
        const { order } = await control({ method: 'agent_view', actor, name: 'workspace_topics',
          args: { workspace_id: 'w1', folder_id: folder.id, order_scope: 'level', limit: 20 } });
        // The leading unranked arrival leaves the two saved ranks alone.
        assert.deepEqual(order.entries.map(entry => entry.id), ['sibling-1', 'sibling-2']);
        siblings.unshift(id); siblings.pop();
      } else {
        assert.equal(new URL(page.url()).searchParams.get('topic'), address);
        assert.equal(await row(id).locator('.topic-rail-title').textContent(), title + ' edited');
        if (density === 'compact') {
          // At the root, the first creation has to pass an unranked folder.
          const { order } = await control({ method: 'agent_view', actor, name: 'workspace_topics',
            args: { workspace_id: 'w1', scope: 'root', order_scope: 'level', limit: 20 } });
          assert.deepEqual(order.entries.slice(0, 2).map(entry => entry.id), [id, folder.id]);
        }
      }
      assert.equal(await row(id).count(), 1);
      assert.ok(trial.initialScroll > 0);
      assert.equal(trial.linkInk, trial.inputInk);
      assert.equal(trial.inline, true);
      for (const time of ['navigation', 'ready', 'rail', 'heading', 'highlight']) {
        assert.ok(trial[time] >= trial.publish && trial[time] < trial.released, JSON.stringify(trial));
      }
      assert.equal(trial.reads.filter(v => v === 'topic_opening').length, 1);
      for (const metric of ['missing', 'duplicates', 'shift', 'bounce', 'resize', 'scroll', 'foldShift', 'outcomeShift']) assert.equal(trial[metric], 0, JSON.stringify(trial));
      await page.screenshot({ path: out + '/' + level + '-' + density + '.png' });
    }
    if (density !== 'compact') {
      // Folding a folder is an outside click. If its save fails, the
      // closed folder must not conceal or accidentally resend the draft.
      const draft = editor(folder.id);
      let attempts = 0;
      await page.route('**/api/command', async route => {
        const request = route.request().postDataJSON();
        if (request.kind !== 'opening.save') return route.continue();
        attempts++;
        // A lost connection is replayed automatically by the transport.
        // This check is for a recorded refusal and a later pencil press.
        await route.fulfill({ status: 403, json: { instance_id: request.instance_id,
          operation_id: request.operation_id, kind: request.kind, recorded: true, status: 'rejected',
          error: { code: 'FORBIDDEN', message: 'This title was refused.' } } });
      });
      await name.hover();
      await page.locator('#ol-pencil-' + folder.id).click();
      await draft.fill('Keep the refused title');
      const fold = density === 'regular' ? name : disclosure;
      await fold.click();
      const refusal = folderBox.locator('.one-line-state:not(.quiet):not([hidden])');
      await refusal.waitFor({ state: 'attached' });
      assert.equal(await fold.getAttribute('aria-expanded'), 'false');
      if (fold === disclosure) await disclosure.click();
      await refusal.waitFor();
      assert.match(await refusal.textContent(), /This title was refused/);
      if (fold === name) {
        await name.click();
        assert.equal(await name.getAttribute('aria-expanded'), 'true');
        assert.match(await refusal.textContent(), /This title was refused/);
      }
      await name.hover();
      await page.locator('#ol-pencil-' + folder.id).click();
      assert.equal(await draft.inputValue(), 'Keep the refused title');
      assert.ok(await draft.evaluate(el => el === document.activeElement));
      assert.equal(attempts, 1);
      report.refusal = await refusal.textContent();
      await draft.fill('');
      await draft.press('Escape');
    }
    await page.close();
  }
  // A topic with messages admits inline writing. A brand new empty topic
  // above retains the separate first-agent selection contract.
  report.actions = [];
  for (const act of ['topic-write', 'topic-rename']) {
    page = await browser.newPage();
    const reads = [], delay = Promise.withResolvers();
    page.on('pageerror', error => report.errors.push(error.message));
    await page.route('**/api/view', async route => {
      const { name } = route.request().postDataJSON();
      reads.push(name);
      if (['memory_items', 'members', 'workspace'].includes(name)) await delay.promise;
      await route.continue();
    });
    try {
      await page.goto(origin + '/?topic=' + address + '#act=' + act, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(id => document.body.dataset.ready === 'true' && !location.hash &&
        document.activeElement.id === id, act === 'topic-write' ? 'inline-writing-body' : 'topic-rename', { timeout: 5000 });
      assert.equal(reads.filter(name => name === 'topic_opening').length, 1);
      report.actions.push({ act, focus: await page.evaluate(() => document.activeElement.id), reads: [...reads] });
    } finally {
      delay.resolve();
      await page.unrouteAll({ behavior: 'wait' });
      await page.close();
    }
  }
  assert.deepEqual(report.errors, []);
} finally {
  if (page && !page.isClosed()) {
    report.last = await page.evaluate(() => window.measuring ?? null).catch(() => null);
    await page.screenshot({ path: out + '/last.png' }).catch(() => {});
  }
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(out + '/results.json', JSON.stringify(report, null, 2));
}

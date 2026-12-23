// node tests/rail_drop_1622_native.mjs OUT chromium|webkit [--before]
// Run the same driver from a clean base checkout with --before for the control.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, flag] = process.argv.slice(2), before = flag === '--before';
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  build: pencilBuild(['folder-drag.mjs', 'folder-selection.mjs', 'rails.css']), before, cases: [], errors: [] };
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
function committed(receipt) {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
}

// Dispatch precise coordinates against the actual browser hit test and the
// production document listeners. Separate mouse drags below exercise the OS gesture.
function install(tree, { ids, opened, closed, child }) {
  const rail = tree.closest('.rail');
  // Give both ends a real strip of blank space wider than the old 7 px limit.
  tree.querySelector('.ol-folder-list').style.paddingBlock = '18px';
  const topic = i => tree.querySelector(`a[data-topic-id="${ids[i]}"]`);
  const folder = id => tree.querySelector(`.ol-folder[data-folder-id="${id}"] > button.ol-folder-name`);
  const line = () => document.querySelector('.ol-topic-drop-line:not([hidden])');
  const marked = () => tree.querySelector('[data-folder-drop]');
  const rect = node => node.getBoundingClientRect();
  const at = (node, fraction = .5) => {
    const { left, top, width, height } = rect(node);
    return [Math.floor(left + width / 2), Math.floor(top + height * fraction)];
  };
  let measuring = false, reads = 0, source, transfer;
  for (const method of ['getBoundingClientRect', 'getClientRects']) {
    const real = Element.prototype[method];
    Element.prototype[method] = function(...args) {
      if (measuring) reads++;
      return real.apply(this, args);
    };
  }
  function send(type, [clientX, clientY], altKey = false) {
    const node = type === 'dragstart' || type === 'dragend' ? source : document.elementFromPoint(clientX, clientY);
    const event = new DragEvent(type, { clientX, clientY, altKey, bubbles: true, cancelable: true, dataTransfer: transfer });
    measuring = type === 'dragover' || type === 'dragenter';
    try {
      return !node.dispatchEvent(event);
    } finally {
      measuring = false;
    }
  }
  function start(row) {
    source = row;
    transfer = new DataTransfer();
    send('dragstart', at(source));
    if (!document.querySelector('.ol-topic-drag-tag')) throw Error('drag failed to start');
    reads = 0;
  }
  function over(point, alt = false) {
    const accepted = send('dragover', point, alt), row = marked();
    return { accepted, style: row?.dataset.folderDrop, line: !!line(), source: row === source,
      folder: row?.closest('.ol-folder')?.dataset.folderId, reads };
  }
  function end(point) {
    if (point) send('drop', point);
    send('dragend', at(source));
    if (marked() || line() || document.querySelector('.ol-topic-drag-tag')) throw Error('drag did not clear');
  }
  window.probe = {
    sweep(kind) {
      start(kind === 'topic' ? topic(1) : folder(closed));
      const bounds = rect(tree), railRect = rect(rail), own = rect(source);
      const stars = rect(tree.querySelector(`.ol-dossiers[data-parent-topic-id="${ids[0]}"]`));
      const first = rect(tree.querySelector('.ol-folder-list > :not([hidden])'));
      const rows = [...tree.querySelector('.ol-folder-list').children].filter(row => row.getClientRects().length);
      const last = rect(rows.at(-1));
      const result = { kind, samples: 0, misses: 0, examples: [], stars: 0, held: 0, padding: 0,
        above: 0, below: 0, gaps: 0, reads: 0, wrongHeld: 0 };
      const mid = Math.floor((railRect.left + railRect.right) / 2);
      for (const x of [Math.ceil(railRect.left) + 2, mid, Math.floor(railRect.right) - 3]) {
        for (let y = Math.ceil(bounds.top); y < bounds.bottom; y += 2) {
          const hit = document.elementFromPoint(x, y);
          const to = over([x, y]);
          result.samples++;
          if (x !== mid) result.padding++;
          if (y >= stars.top && y < stars.bottom) result.stars++;
          if (y < first.top) result.above++;
          if (y >= last.bottom) result.below++;
          if (hit?.matches('.topic-list')) result.gaps++;
          if (y >= own.top && y < own.bottom) {
            result.held++;
            if (!to.source || !to.line) result.wrongHeld++;
          }
          if (!to.accepted || !to.style || (to.style !== 'inside') !== to.line) {
            result.misses++;
            if (result.examples.length < 5) result.examples.push({ x, y, hit: hit?.className, to });
          }
        }
      }
      result.reads = reads;
      end();
      return result;
    },
    bands() {
      start(topic(1));
      const bands = id => [.1, .3, .5, .7, .9].map(fraction => over(at(folder(id), fraction)).style);
      const result = { opened: bands(opened), closed: bands(closed), child: over(at(topic(2))),
        header: over(at(tree.querySelector(':scope > .ol-row'))), option: over(at(topic(0)), true),
        outside: over([innerWidth - 30, 100]) };
      over(at(topic(0)));
      send('dragenter', [innerWidth - 30, 100]);
      result.staleCue = !!(marked() || line());
      const stars = tree.querySelector(`.ol-dossiers[data-parent-topic-id="${ids[0]}"]`);
      const top = rect(topic(0)).top, bottom = rect(stars).bottom, middle = (top + bottom) / 2;
      const x = at(topic(0))[0];
      over([x, Math.floor(middle - 1)]);
      result.before = rect(line()).top + 1 <= top + .5;
      over([x, Math.ceil(middle + 1)]);
      result.after = rect(line()).top + 1 >= bottom - .5;
      tree.setAttribute('inert', '');
      result.inert = over(at(topic(0)));
      tree.removeAttribute('inert');
      end();
      start(folder(opened));
      result.self = over(at(folder(opened)));
      result.descendant = over(at(folder(child)));
      end(at(folder(child)));
      return result;
    },
    noop(kind) {
      start(kind === 'folder' ? folder(opened) : topic(1));
      const point = kind === 'folder' ? at(topic(2)) : at(source);
      const result = over(point);
      end(point);
      return result;
    },
    corner() {
      start(topic(1));
      const { reads } = over([795, 599]);
      // Read the rendered position only after the instrumented handler returns.
      const { left, top, right, bottom } = rect(document.querySelector('.ol-topic-drag-tag'));
      end();
      return { left, top, right, bottom, reads };
    },
    hover() { start(topic(1)); return over(at(folder(closed))); },
    opened() { return over(at(topic(4))); },
    scroll(direction) {
      if (!line() && !marked()) start(topic(1));
      const box = rect(rail);
      const x = Math.floor(box.left + box.width / 2);
      const edges = [...rail.querySelectorAll('.ol-selection-bar:not([hidden]), .rail-foot')].map(rect)
        .filter(edge => edge.left <= x && x < edge.right);
      const bottom = Math.min(box.bottom, ...edges.map(edge => edge.top));
      const point = [x, Math.floor(direction > 0 ? bottom - 12 : box.top + 12)];
      const to = over(point);
      return { ...to, point, hit: document.elementFromPoint(...point)?.outerHTML.slice(0, 160),
        tree: rect(tree).toJSON(), rail: box.toJSON(), topics: rect(tree.querySelector('.ol-topics')).toJSON(),
        top: rail.scrollTop, max: rail.scrollHeight - rail.clientHeight };
    },
    state() { return { top: rail.scrollTop, line: !!line(), style: marked()?.dataset.folderDrop, reads }; },
    async scrolled(from, delta) {
      const until = performance.now() + 3000;
      while (Math.sign(delta) * (rail.scrollTop - from) < Math.abs(delta)) {
        if (performance.now() >= until) throw Error('Scroll stalled at ' + JSON.stringify(this.state()));
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      return this.state();
    },
    async atEnd() {
      const until = performance.now() + 3000;
      let settled = 0, previous = rail.scrollTop;
      while (settled < 5) {
        if (performance.now() >= until) throw Error('The rail did not stop');
        await new Promise(resolve => requestAnimationFrame(resolve));
        settled = previous === rail.scrollTop ? settled + 1 : 0;
        previous = rail.scrollTop;
      }
      return { ...this.state(), bottom: rect(tree).bottom };
    },
    end,
  };
}

let browser;
try {
  const { actor, origin } = await control({ method: 'ready' });
  const workspace_id = 'rail-' + engine, title = 'Site planning';
  committed((await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title }] }))[0]);
  const names = ['Field notes', 'Crew roster', 'Trail maps', 'Tools', 'Bridges', 'Drainage', 'Equipment', 'Schedule'];
  const topics = names.map((title, i) => ({ workspace_id, title, id: workspace_id + '-topic-' + i }));
  const ids = topics.map(item => item.id);
  const created = (await control({ method: 'navigation_topics', topics })).map(committed);
  committed(await control({ method: 'stack_act', sender: actor, message_id: created[0].message_id,
    kind: 'message.star', args: { starred: true }, operation_id: workspace_id + '-star' }));
  let serial = 0;
  const create = async args => committed(await control({ method: 'folder', kind: 'folder.create', args,
    target: { workspace_id }, operation_id: workspace_id + '-folder-' + ++serial })).folder.id;
  const opened = await create({ name: 'Operations', topic_ids: [ids[2]] });
  const child = await create({ name: 'Inspection', parent_id: opened, topic_ids: [ids[3]] });
  const closed = await create({ name: 'Repairs', topic_ids: [ids[4], ids[5]] });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => report.errors.push(error.message));
  const commands = report.commands = [];
  page.on('request', req => {
    if (!req.url().endsWith('/api/command')) return;
    const { kind } = req.postDataJSON();
    if (kind.startsWith('folder.') || kind === 'outline.order_set') commands.push(kind);
  });
  await page.addInitScript(() => localStorage.setItem('theseus-rail-spacing', 'roomy'));
  await page.goto(origin + '/?topic=' + ids[0]);
  await page.locator('body[data-ready=true]').waitFor();
  report.served = await verifyPencilBuild(page, report.build);
  const tree = page.locator(`.ol-outcome[data-workspace-id="${workspace_id}"]`);
  const open = async row => { if (await row.getAttribute('aria-expanded') === 'false') await row.click(); };
  await open(tree.locator('.ol-disclosure'));
  await open(tree.locator(`.ol-folder[data-folder-id="${opened}"] > .ol-folder-name`));
  const link = i => tree.locator(`a[data-topic-id="${ids[i]}"]`);
  await link(2).waitFor();
  await tree.locator('.ol-dossiers .ol-dossier').first().waitFor();
  await tree.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await tree.evaluate(install, { ids, opened, closed, child });
  const shot = label => page.screenshot({ path: join(out, engine + '-' + label + '.png') });
  for (const kind of ['topic', 'folder']) {
    const sweep = await page.evaluate(kind => probe.sweep(kind), kind);
    report.cases.push(sweep);
    console.log(JSON.stringify(sweep));
    for (const name of ['stars', 'held', 'above', 'below', 'padding', 'gaps']) assert(sweep[name] > 0, name);
    if (before) assert(sweep.misses > 0 && sweep.reads > 0);
    else assert.deepEqual([sweep.misses, sweep.reads, sweep.wrongHeld], [0, 0, 0]);
  }
  if (!before) {
    const bands = report.bands = await page.evaluate(() => probe.bands());
    assert.deepEqual(bands.opened, ['before', 'before', 'before', 'before', 'before']);
    assert.deepEqual(bands.closed, ['before', 'inside', 'inside', 'inside', 'after']);
    assert.equal(bands.child.folder, opened);
    assert(['before', 'after'].includes(bands.child.style));
    assert.equal(bands.header.style, 'inside');
    for (const key of ['option', 'outside', 'descendant', 'inert']) assert.equal(bands[key].accepted, false, key);
    assert.equal(bands.staleCue, false);
    assert(bands.self.line && bands.self.source && bands.before && bands.after);
    for (const kind of ['topic', 'folder']) {
      const result = await page.evaluate(kind => probe.noop(kind), kind);
      assert(result.accepted && result.line && result.source && !result.reads);
    }
    const start = await link(1).boundingBox();
    const x = start.x + start.width / 2, y = start.y + start.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 14, y, { steps: 5 });
    await page.mouse.move(x + 13, y);
    await page.locator('.ol-topic-drop-line').waitFor();
    await shot('held');
    await page.mouse.up();
    await page.locator('.ol-topic-drag-tag').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.kept-dossier-toast:visible').count(), 0);
    assert.deepEqual(commands, []);

    const over = await page.evaluate(() => probe.hover());
    assert.equal(over.style, 'inside');
    await shot('inside');
    await link(4).waitFor();
    const loaded = report.hover = await page.evaluate(() => probe.opened());
    assert.equal(loaded.folder, closed);
    assert(['before', 'after'].includes(loaded.style));
    assert.equal(loaded.reads, 0);
    await page.evaluate(() => probe.end());

    await page.setViewportSize({ width: 800, height: 600 });
    const corner = report.corner = await page.evaluate(() => probe.corner());
    assert.equal(corner.reads, 0);
    assert(corner.left >= 8 && corner.top >= 8 && corner.right <= 792 && corner.bottom <= 592,
      JSON.stringify(corner));

    await page.setViewportSize({ width: 1280, height: 360 });
    await tree.evaluate(el => el.scrollIntoView({ block: 'start' }));
    const initial = await page.evaluate(() => probe.state());
    const down = await page.evaluate(() => probe.scroll(1));
    report.down = down;
    assert(down.accepted, JSON.stringify(down));
    const lower = await page.evaluate(top => probe.scrolled(top, 45), initial.top);
    await shot('scroll');
    const end = await page.evaluate(() => probe.atEnd());
    assert(end.style && end.bottom > down.point[1], JSON.stringify(end));
    const up = await page.evaluate(() => probe.scroll(-1));
    assert(up.accepted, JSON.stringify(up));
    const upper = await page.evaluate(top => probe.scrolled(top, -25), end.top);
    report.scroll = { initial, lower, end, upper };
    assert(lower.style && upper.style && !upper.reads);
    await page.evaluate(() => probe.end());
    assert.deepEqual(commands, []);
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}

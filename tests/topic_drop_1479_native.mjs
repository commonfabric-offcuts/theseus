// node tests/topic_drop_1479_native.mjs OUT chromium|webkit [--before]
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

async function setup(workspace_id, title, actor) {
  committed((await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace_id, title }] }))[0]);
  const names = ['Field notes', 'Crew roster', 'Trail maps', 'Tools', 'Bridges', 'Drainage', 'Equipment'];
  const topics = names.map((title, i) => ({ workspace_id, title, id: workspace_id + '-topic-' + i }));
  const opened = (await control({ method: 'navigation_topics', topics })).map(committed);
  committed(await control({ method: "stack_act", sender: actor, message_id: opened[0].message_id,
    kind: 'message.star', args: { starred: true }, operation_id: workspace_id + '-star' }));
  const ids = topics.map(item => item.id);
  let serial = 0;
  const create = async args => committed(await control({ method: 'folder', kind: 'folder.create', args,
    target: { workspace_id }, operation_id: workspace_id + '-create-' + ++serial })).folder.id;
  const parent = await create({ name: 'Operations', topic_ids: [ids[2]] });
  const source = await create({ name: 'Inspection', parent_id: parent, topic_ids: ids.slice(3, 5) });
  const other = await create({ name: 'Repairs', parent_id: parent, topic_ids: ids.slice(5) });
  return { ids, parent, source, other };
}

async function check(browser, actor, origin, look, long) {
  const key = engine + '-' + look + (long ? '-long' : ''), workspace_id = 'trails-' + key;
  const title = long ? 'Trail maintenance '.repeat(17).slice(0, 300) : 'Trail maintenance';
  const { ids, parent, source, other } = await setup(workspace_id, title, actor);
  // Leave room for earlier fixture outcomes and the sticky selection bar.
  // The offscreen case below still shrinks the viewport to 580 px.
  const context = await browser.newContext({ viewport: { width: 1280, height: 1100 } });
  await context.addInitScript(look => {
    localStorage.setItem('theseus-look', look);
    localStorage.setItem('theseus-rail-spacing', 'roomy');
  }, look);
  const page = await context.newPage(), commands = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/command') return;
    const { kind, args } = request.postDataJSON();
    if (kind.startsWith('folder.') || kind === 'outline.order_set') commands.push({ kind, args });
  });
  const tree = page.locator(`#outline .ol-outcome[data-workspace-id="${workspace_id}"]`);
  const root = tree.locator(':scope > .ol-row');
  const name = id => tree.locator(`.ol-folder[data-folder-id="${id}"] > .ol-folder-name`);
  const link = i => tree.locator(`a.nav-item[data-topic-id="${ids[i]}"]`);
  const occurrence = folder => {
    const list = folder ? `.ol-folder[data-folder-id="${folder}"] > .ol-folder-body > .ol-folder-topics > .ol-folder-children`
      : '.ol-folder-list';
    return tree.locator(`${list} > a[data-topic-id="${ids[3]}"]`);
  };
  const stars = tree.locator(`.ol-dossiers[data-parent-topic-id="${ids[0]}"] .ol-dossier`).first();
  const tag = page.locator('.ol-topic-drag-tag'), line = page.locator('.ol-topic-drop-line');
  const shot = label => page.screenshot({ path: join(out, key + '-' + label + '.png') });
  const open = async row => { if (await row.getAttribute('aria-expanded') === 'false') await row.click(); };
  const center = async row => {
    const { x, y, width, height } = await row.boundingBox();
    return { x: x + width / 2, y: y + height / 2 };
  };
  const gap = async (a, b) => {
    const [upper, lower] = (await Promise.all([a.boundingBox(), b.boundingBox()])).sort((l, r) => l.y - r.y);
    const x = Math.round(upper.x + upper.width / 2);
    for (let y = Math.ceil(upper.y + upper.height); y < lower.y; y++) {
      if (await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.matches('.topic-list'), { x, y })) return { x, y };
    }
    assert.fail('No native gap between ' + JSON.stringify([upper, lower]));
  };
  const action = async (kind, run) => {
    // Root placement updates arrive before the open folders refresh. Wait for
    // their reads before starting a second gesture, including Undo.
    const refreshed = kind === 'outline.order_set' ? [] : [source, other].map(folder => page.waitForResponse(r => {
      if (!r.url().endsWith('/api/view')) return false;
      const { name, args } = r.request().postDataJSON();
      return name === 'workspace_topics' && args.folder_id === folder;
    }).then(r => r.finished()));
    const [response] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/command') &&
      r.request().postDataJSON().kind === kind), run(), ...refreshed]);
    return committed(await response.json());
  };
  const placement = async (index = 3) => {
    const topics = await control({ method: 'agent_view', actor, name: 'workspace_topics', args: { workspace_id, limit: 20 } });
    const { home, aliases } = topics.items.find(item => item.id === ids[index]);
    return { home, aliases };
  };
  const drag = async (label, locate, dest, { alt = false, reorder = false, mixedFrom, heldRow } = {}) => {
    const mixed = mixedFrom !== undefined;
    if (mixed) {
      await link(0).click({ modifiers: ['Meta'] });
      await link(3).click({ modifiers: ['Meta'] });
      await page.getByText('2 selected', { exact: true }).waitFor();
    }
    const alias = alt && dest === other, blocked = alt && !alias;
    const invalid = blocked || before && !alias && !reorder;
    const positioned = !before && !invalid && !reorder;
    const count = commands.length;
    const start = await center(link(mixedFrom ?? 3));
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 12, start.y, { steps: 4 });
    await tag.waitFor();
    if (alt) await page.keyboard.down('Alt');
    const point = await locate();
    await page.mouse.move(point.x, point.y, { steps: 10 });
    await page.mouse.move(point.x + 1, point.y);
    if (heldRow) {
      const cue = await heldRow.getAttribute('data-folder-drop');
      const marker = await line.boundingBox();
      const row = await heldRow.boundingBox();
      await shot(label);
      await page.mouse.up();
      await tag.waitFor({ state: 'detached' });
      const homes = await Promise.all([placement(0), placement(3)]);
      const toast = await page.locator('.kept-dossier-toast:visible').count();
      report.cases.push({ key, label, cue, marker, row, homes, toast, writes: commands.slice(count) });
      assert.deepEqual(commands.slice(count), [], label);
      assert.deepEqual(homes, [{ home: null, aliases: [] }, { home: source, aliases: [] }]);
      assert.equal(toast, 0);
      assert.equal(cue, 'before');
      assert(marker && Math.abs(marker.y + 1 - row.y) <= 1, JSON.stringify({ marker, row }));
      await page.keyboard.press('Escape');
      return;
    }
    const target = dest ? name(dest) : root;
    if (!invalid && !reorder && !positioned) await target.and(page.locator('[data-folder-drop=inside]')).waitFor();
    if (reorder || positioned) await line.waitFor();
    const position = positioned ? await tree.locator('[data-folder-drop=before], [data-folder-drop=after]').evaluate(row => {
      const key = row.dataset.topicId ? 'topic:' + row.dataset.topicId : 'folder:' + row.closest('.ol-folder').dataset.folderId;
      return { [row.dataset.folderDrop]: key };
    }) : {};
    const info = await tag.evaluate(el => {
      const { left, top, right, bottom } = el.getBoundingClientRect(), text = el.firstElementChild;
      return { text: el.innerText.trim(), fits: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight,
        ellipsis: getComputedStyle(text).textOverflow === 'ellipsis' && text.scrollWidth > text.clientWidth };
    });
    report.cases.push({ key, label, ...info });
    if (positioned) {
      const contrast = await tag.evaluate(row => {
        const luminance = color => {
          const [r, g, b] = color.match(/\d+/g).map(value => {
            const n = Number(value) / 255;
            return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
          });
          return .2126 * r + .7152 * g + .0722 * b;
        };
        const text = row.firstElementChild;
        const ink = luminance(getComputedStyle(text).color), fill = luminance(getComputedStyle(row).backgroundColor);
        return (Math.max(ink, fill) + .05) / (Math.min(ink, fill) + .05);
      });
      report.cases.at(-1).contrast = contrast;
      assert(contrast >= 4.5, label + ' destination contrast ' + contrast);
    }
    assert(info.fits);
    assert.equal(await line.isVisible(), reorder || positioned);
    if (invalid) assert.equal(await tree.locator('[data-folder-drop]').count(), 0);
    if (!before && !reorder) {
      const destination = dest === other ? 'Repairs' : dest === parent ? 'Operations' : title;
      assert.equal(info.text.includes('alias ↗'), alias);
      if (blocked) assert.equal(info.text, '1 topic');
      else assert(info.text.startsWith((mixed ? '2 topics → ' : '1 topic → ') + destination), info.text);
      if (long) assert(info.ellipsis);
    }
    await shot(label);
    if (invalid) {
      await page.mouse.up();
      if (alt) await page.keyboard.up('Alt');
      await tag.waitFor({ state: 'detached' });
      assert.equal(commands.length, count);
      assert.deepEqual(await placement(), { home: source, aliases: [] });
      await page.keyboard.press('Escape');
      return;
    }
    const kind = reorder ? 'outline.order_set' : 'folder.place';
    await action(kind, () => page.mouse.up());
    if (alt) await page.keyboard.up('Alt');
    await tag.waitFor({ state: 'detached' });
    assert.equal(commands.length, count + 1);
    if (!reorder) {
      const topic_ids = mixed ? [ids[0], ids[3]] : [ids[3]];
      assert.deepEqual(commands.at(-1).args, { mode: alias ? 'alias' : 'move', topic_ids, dest, ...position });
      if (mixed) assert.deepEqual(await placement(0), { home: null, aliases: [] });
      assert.deepEqual(await placement(), { home: alias ? source : dest, aliases: alias ? [dest] : [] });
      await occurrence(dest).waitFor();
      if (!alias) await occurrence(source).waitFor({ state: 'detached' });
    }
    const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true });
    await undo.waitFor();
    await action(reorder ? kind : 'folder.place_undo', () => undo.click());
    await undo.waitFor({ state: 'hidden' });
    if (mixed) assert.deepEqual(await placement(0), { home: null, aliases: [] });
    assert.deepEqual(await placement(), { home: source, aliases: [] });
    await occurrence(source).waitFor();
    if (!reorder) await occurrence(dest).waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
  };
  try {
    await page.goto(origin + '/?topic=' + ids[0]);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, report.build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    await open(tree.locator('.ol-disclosure'));
    await open(name(parent));
    await link(2).waitFor();
    await open(name(source));
    await link(3).waitFor();
    await open(name(other));
    await link(6).waitFor();
    await stars.waitFor();
    await tree.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await drag('outcome-row', () => center(link(0)), null);
    if (long) return;
    if (!before) {
      await drag('held-root', () => center(link(0)), null, { mixedFrom: 3, heldRow: link(0) });
      await drag('held-stars', () => center(stars), null, { mixedFrom: 3, heldRow: link(0) });
      await drag('held-folder', () => center(link(3)), source, { mixedFrom: 0, heldRow: link(3) });
    }
    await drag('reorder', async () => {
      const end = await link(4).boundingBox();
      const y = (await center(link(3))).y < end.y ? end.y + end.height - 4 : end.y + 4;
      return { x: end.x + end.width / 2, y };
    }, null, { reorder: true });
    await drag('outcome-gap', () => gap(link(0), link(1)), null);
    await drag('starred-child', () => center(stars), null);
    await drag('parent', () => center(link(2)), parent);
    await drag('sibling', () => center(link(5)), other);
    await drag('sibling-gap', () => gap(link(5), link(6)), other);
    await drag('option-topic', () => center(link(5)), before ? null : other, { alt: true });
    await drag('option-gap', () => gap(link(5), link(6)), before ? null : other, { alt: true });
    await drag('option-name', () => center(name(other)), other, { alt: true });
    await drag('mixed-from-root', () => center(link(1)), null, { mixedFrom: 0 });
    await drag('mixed-from-folder', () => gap(link(0), link(1)), null, { mixedFrom: 3 });

    await page.setViewportSize({ width: 1280, height: 580 });
    await root.evaluate(el => {
      const rail = el.closest('.rail');
      rail.scrollTop += el.getBoundingClientRect().bottom - rail.getBoundingClientRect().top + 4;
    });
    assert(await root.evaluate(el => el.getBoundingClientRect().bottom <= el.closest('.rail').getBoundingClientRect().top));
    await drag('offscreen', () => center(link(0)), null);
  } catch (error) {
    await shot('failure').catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

let browser;
try {
  const { actor, origin } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const look of ['black', 'paper']) for (const long of [false, true]) {
    await check(browser, actor, origin, look, long);
    console.log(engine, look, long ? 'long' : 'regular', 'passed');
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}

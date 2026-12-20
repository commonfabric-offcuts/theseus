// Run from the candidate or its base (--before) with the same seeded reads.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-knowledge.mjs', 'topic-pins.mjs', 'outcome-knowledge.mjs',
  'team-page.css', 'stack-look.css', ...(before ? [] : ['knowledge-shelf.mjs', 'pin-panel.mjs'])]);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser;


const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
};

async function setup() {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const command = async (kind, target, args, expected = {}) => committed(await api.command({
    v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
    expected: { ...expected, authority: { authority_id, authority_epoch } },
  }));
  const { conversation } = await control({ method: 'item_757', action: 'outcome_knowledge_setup' });
  await control({ method: 'item_757', action: 'knowledge_resource_pages', topic: 't1', count: 16 });
  for (const topic_id of ['t1', conversation]) {
    for (const name of ['North pier', 'South pier']) {
      committed(await control({ method: 'agent_message', sender: 'person', source: 'topic', topic_id,
        operation_id: crypto.randomUUID(), body: '[' + name + ' guide](https://example.invalid/preview/' + name[0] + ')',
        attachments: [{ name: name + '.png', png: [640, name === 'North pier' ? 340 : 400] },
          { name: name + '.txt', text: name + ' inspection' }] }));
    }
  }
  await command('memory.revise', { item_id: 'outcome-knowledge-page-1' }, {
    title: 'Newest harbor plan', body: 'Check the east railing.\n\nFollow up with the harbor master.',
    attachments: [], references: [],
  }, { item_revision: 1 });
  const topics = [0, 3].map(n => ({ workspace_id: 'knowledge-home-blank', id: 'no-wikis-' + n, title: 'Local records ' + n }));
  for (const receipt of await control({ method: 'navigation_topics', topics })) committed(receipt);
  for (const subject of ['Slips', 'Gates', 'Ramps'])
    await command('knowledge.add', { topic_id: 'no-wikis-3' }, { subject, words: subject + ' checked.', sources: [] });
  return { origin, conversation };
}

// Composite the browser's resolved colors, including color-mix, over their
// actual ancestors. Measure text at rest, not antialiased edge pixels.
function contrast(el) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const layers = [];
  for (let node = el; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
  const draw = color => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
  };
  const luminance = () => {
    const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(v => v / 255)
      .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
  };
  for (const layer of layers) draw(layer);
  const bg = luminance();
  draw(getComputedStyle(el).color);
  const fg = luminance();
  return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
}

async function check(page, name, result, phone, frame) {
  const home = page.locator('.topic-knowledge-home');
  const facts = home.locator('.knowledge-all-facts');
  const grid = home.locator('.knowledge-grid');
  const rows = grid.locator(".topic-pin-open[data-resource-key]");
  const count = home.locator('.knowledge-resource-count');
  const outcome = name === 'outcome';
  const empty = name.startsWith('no-wikis');
  const n = empty ? Number(name.at(-1)) : 3;
  await home.locator('.knowledge-summary').filter({ hasText: n + ' facts · ' + (empty ? 0 : outcome ? 4 : 3) + ' wikis' }).waitFor();
  if (before) {
    await home.locator('.knowledge-resources [data-key=images]').waitFor();
    if (outcome) await home.locator('.outcome-knowledge-page-row').first().waitFor();
  } else {
    await grid.waitFor();
    if (!empty) {
      await rows.nth(phone ? 7 : 13).waitFor();
      await grid.locator('a[data-rail-image] img').first().waitFor();
      await grid.locator('a[data-outcome-link]').first().waitFor();
    }
  }
  result.assets = await verifyPencilBuild(page, build);
  await page.evaluate(() => document.fonts.ready);
  await frame('newest');
  if (before) {
    if (outcome && !phone) await dockNotebook(page, home.locator('.outcome-knowledge-pages .notebook-create'), result);
    return;
  }
  assert.ok(await home.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth));
  if (empty) {
    assert.equal(await facts.locator('span').innerText(), n ? '· 3 · by subject ›' : '· 0 ›');
    assert.ok(await facts.isVisible());
    assert.equal(await home.locator('.knowledge-facts').isVisible(), false);
    await facts.click();
    await home.locator('.knowledge-facts').waitFor();
    await home.getByRole('button', { name: /Add a fact/ }).waitFor();
    if (n) {
      const subject = home.locator('.knowledge-group').first();
      assert.ok(await subject.evaluate(el => getComputedStyle(el).display === 'block' &&
        el.querySelector('h3').clientWidth > el.clientWidth * .8));
    }
    await home.locator('.knowledge-facts-back').click();
    assert.ok(await facts.evaluate(el => document.activeElement === el));
    return;
  }
  const keys = () => rows.evaluateAll(all => all.map(node => node.dataset.resourceKey));
  result.keys = await keys();
  result.total = await count.textContent();
  assert.equal(result.keys.length, phone ? 8 : 14);
  if (outcome) assert.equal(result.keys[0], 'page:outcome-knowledge-page-1');
  else assert.equal(result.keys.find(key => key.startsWith('page:')), 'page:knowledge-resource-t1-15');
  const newest = home.getByRole('button', { name: 'Newest', exact: true });
  const kind = home.getByRole('button', { name: 'By kind', exact: true });
  const add = home.locator('.knowledge-add');
  assert.equal(await newest.getAttribute('aria-pressed'), 'true');
  assert.equal(await add.getAttribute('title'), 'New page · Add file · Add link');
  await add.press('Enter');
  const menu = page.getByRole('menu', { name: 'Add to notes, files and links' });
  await menu.waitFor();
  if (!outcome) await frame('add');
  const actions = menu.getByRole('menuitem');
  assert.deepEqual(await actions.allInnerTexts(), ['New page', 'Add file', 'Add link']);
  if (phone) {
    const rect = await menu.boundingBox();
    assert.ok(rect.x >= 0 && rect.x + rect.width <= 390);
    assert.ok((await actions.first().boundingBox()).height >= 44);
  }
  await page.keyboard.press('ArrowDown');
  assert.ok(await actions.nth(1).evaluate(el => el === document.activeElement));
  await page.keyboard.press('Escape');
  assert.ok(await add.evaluate(el => document.activeElement === el));
  await kind.press('Space');
  assert.equal(await kind.getAttribute('aria-pressed'), 'true');
  assert.equal(await add.isVisible(), false);
  assert.deepEqual((await keys()).sort(), [...result.keys].sort());
  assert.deepEqual(await grid.locator('h3').allTextContents(), ['Pages', 'Files', 'Links']);
  assert.equal(await grid.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
  const plus = grid.locator('.knowledge-add-tile');
  const opacities = () => plus.evaluateAll(all => all.map(node => Number(getComputedStyle(node).opacity)));
  await page.mouse.move(1, 1);
  assert.deepEqual(await opacities(), phone ? [1, 1, 1] : [0, 0, 0]);
  await frame('kind');
  result.contrast = {
    newest: await newest.evaluate(contrast), byKind: await kind.evaluate(contrast),
    group: await grid.locator('h3').first().evaluate(contrast),
    add: await plus.first().locator('.topic-pin-name').evaluate(contrast),
  };
  assert.ok(Object.values(result.contrast).every(value => value >= 4.5), JSON.stringify(result.contrast));
  if (phone) {
    result.contrast.glyph = await plus.first().locator('.topic-pin-icon').evaluate(contrast);
    assert.ok(result.contrast.glyph >= 3, JSON.stringify(result.contrast));
  }
  const filePlus = await plus.nth(1).boundingBox();
  const fileLine = await grid.locator('.knowledge-resource-group').nth(1).locator('.topic-pin-line').first().boundingBox();
  assert.ok(Math.abs(fileLine.width - filePlus.width) < 1 && filePlus.width >= 44);
  if (!phone) assert.ok(Math.abs(fileLine.y - filePlus.y) < 1);
  if (!phone) {
    await grid.locator('.knowledge-resource-group').nth(1).hover();
    assert.deepEqual(await opacities(), [0, 1, 0]);
    await page.mouse.move(1, 1);
    for (let i = 0; i < 3; i++) {
      await plus.nth(i).focus();
      assert.equal((await opacities())[i], 1);
    }
  }
  await plus.last().click();
  const form = home.locator('.link-form');
  await form.waitFor();
  await form.getByRole('button', { name: 'Cancel' }).click();
  const picker = page.waitForEvent('filechooser');
  await plus.nth(1).press('Enter');
  await (await picker).setFiles([]);
  const note = grid.locator('[data-page-id]').first();
  const pic = grid.locator('a[data-rail-image]').first();
  const link = grid.locator('a[data-outcome-link]').first();
  const panels = home.locator('.topic-pin-panel:visible');
  if (!phone) {
    if (!outcome) {
      await note.press('Shift+ArrowDown');
      assert.equal(await grid.locator('[aria-selected=true]').count(), 2);
      await note.click({ button: 'right' });
      await page.getByRole('menu', { name: /pages/i }).waitFor();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
    }
    await pic.press('Alt+t');
    await page.locator('.dossier-tag-picker').waitFor();
    await page.keyboard.press('Escape');
    for (const tile of [note, pic, link]) {
      await tile.click({ button: 'right' });
      const actions = page.locator('.message-menu-list:visible');
      await actions.getByRole('menuitem', { name: 'Open in window', exact: true }).waitFor();
      await actions.getByRole('menuitem', { name: 'Copy link', exact: true }).waitFor();
      if (tile === link) {
        await actions.getByRole('menuitem', { name: 'Rename' }).waitFor();
        await actions.getByRole('menuitem', { name: 'Remove' }).waitFor();
      }
      await page.keyboard.press('Escape');
    }
  }
  await note.click();
  await panels.getByText('Open page ›').waitFor();
  await pic.click();
  await panels.locator('.topic-pin-picture img').waitFor();
  await link.click();
  await panels.getByText('Open link ↗').waitFor();
  assert.equal(await panels.count(), 3);
  if (!outcome) await frame('open');
  await link.click();
  assert.equal(await panels.count(), 2);
  await newest.press('Enter');
  assert.deepEqual(await keys(), result.keys);
  assert.equal(await panels.count(), 2);
  const more = home.locator('.knowledge-resource-more');
  await more.click();
  assert.equal(await rows.count(), Number(result.total.slice(2)));
  await more.click();
  assert.deepEqual(await keys(), result.keys);
  await kind.press('Enter');
  await page.reload();
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await panels.getByText('Open page ›').waitFor();
  await panels.locator('.topic-pin-picture img').waitFor();
  assert.equal(await panels.count(), 2);
  assert.equal(await kind.getAttribute('aria-pressed'), 'true');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await newest.press('Enter');
  result.motion = await grid.evaluate(el => el.getAnimations({ subtree: true }).map(a => a.effect.getTiming().duration));
  assert.ok(result.motion.length > 1 && result.motion.every(t => t === 300));
  await grid.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)));
  await add.click();
  await dockNotebook(page, menu.getByRole('menuitem', { name: 'New page', exact: true }), result);
}

// On desktop the Notebook narrows the wiki grid from five tiles to four.
// Compare that reflow with the control. WebKit may defer a single resize
// notification while hiding the overflow. The grid must then settle.
async function dockNotebook(page, opener, result) {
  assert.deepEqual(result.errors, []);
  await opener.click();
  await page.getByRole('dialog', { name: 'New page', exact: true }).waitFor();
  if (!result.key.includes('-1440-') || !result.key.endsWith('-outcome')) return;
  const heights = await page.locator('.topic-wiki-grid').evaluate(async grid => {
    const sizes = [];
    for (let i = 0; i < 4; i++) {
      await new Promise(requestAnimationFrame);
      sizes.push(grid.clientHeight);
    }
    return sizes;
  });
  assert.ok(heights[1] > 0 && heights.slice(1).every(h => h === heights[1]), JSON.stringify(heights));
  result.dockedWikiHeights = heights;
  if (engine === 'webkit' && result.errors.length) {
    assert.deepEqual(result.errors, ['ResizeObserver loop completed with undelivered notifications.']);
    result.dockNotice = result.errors.pop();
  }
}

// Both sorts use the same permissions. Exercise every combination with the
// real component in a separate DOM host, without changing the live tab.
async function boundaries(page) {
  const report = await page.evaluate(async () => {
    const url = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
    const { KnowledgeShelf } = await import(new URL('knowledge-shelf.mjs', url));
    const { TopicKnowledge } = await import(new URL('topic-knowledge.mjs', url));
    const node = (tag = 'div') => document.createElement(tag);
    const host = node();
    document.body.append(host);
    const owner = Object.assign(Object.create(TopicKnowledge.prototype), {
      doc: document, resources: node(), materialsHead: node(), topic: { id: 'test' }, abort: new AbortController(),
    });
    const creator = {};
    const rail = { win: window, handles: { bootstrap: { actor: 'test', instance_id: 'test' }, workspaceId: 'test' },
      creators: new Map([['topic', creator]]), sectionRowKey: (section, el) => section + el.href, files: { status: node(), add: node('button') },
      links: { form: node(), feedback: node(), anchor: item => Object.assign(node('a'), { href: item.url, linkRecord: item }) },
      dossierSelection: { sync() {} } };
    host.append(owner.resources, owner.materialsHead, rail.files.status, rail.links.form, rail.links.feedback);
    const shelf = new KnowledgeShelf(owner, rail, false);
    const results = [];
    const links = n => Array.from({ length: n }, (_, i) => ({ title: 'L'.repeat(300), url: 'https://example.test/' + i, ms: i }));
    for (let mask = 0; mask < 8; mask++) {
      creator.available = Boolean(mask & 1);
      rail.files.available = () => Boolean(mask & 2);
      rail.links.mayWrite = Boolean(mask & 4);
      const n = [0, 1, 14, 15, 300, 1, 14, 15][mask];
      shelf.update({ notebook: [], images: [] }, links(n));
      const result = { n, menu: shelf.add.hidden ? '' : shelf.add.title, visible: shelf.rows.size };
      if (!shelf.more.hidden) { shelf.toggleAll(); result.expanded = shelf.rows.size; shelf.toggleAll(); }
      shelf.sort(true);
      result.actions = [...shelf.grid.querySelectorAll('.knowledge-add-tile')].map(el => el.title);
      result.visibleAdds = [...shelf.grid.querySelectorAll('.knowledge-add-tile')]
        .filter(el => getComputedStyle(el).opacity === '1').map(el => el.title);
      results.push(result);
      shelf.sort(false);
    }
    shelf.update({ images: [], imagesNext: [20, null], filesCount: { count: 0, exact: false } }, []);
    const searching = shelf.grid.textContent;
    shelf.update({ images: [], imagesNext: null, filesCount: { count: 0, exact: true } }, []);
    const finished = shelf.grid.textContent;
    shelf.clear();
    shelf.update({ images: [], imagesNext: null }, []);
    const recovered = !shelf.shelf.hidden;
    shelf.dispose();
    owner.abort.abort();
    host.remove();
    return { results, searching, finished, recovered };
  });
  for (const [mask, result] of report.results.entries()) {
    const labels = ['New page', 'Add file', 'Add link'].filter((_, i) => mask & (1 << i));
    assert.equal(result.menu, labels.join(' · '));
    assert.deepEqual(result.actions, labels);
    assert.deepEqual(result.visibleAdds, labels.filter(label => label !== 'Add link' || !result.n));
    assert.equal(result.visible, Math.min(result.n, 14));
    if (result.n > 14) assert.equal(result.expanded, result.n);
  }
  assert.equal(report.searching, 'No files found so far.');
  assert.equal(report.finished, 'No notes, files or links yet.');
  assert.ok(report.recovered);
  return report;
}

// Stress long display names without changing Core's filename or link limits.
// Keep the truncated Notebook index distinct from the full current title.
async function longNames(origin, width) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
    reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const long = { page: 'Page '.padEnd(300, 'N'), file: 'Report '.padEnd(296, 'R') + '.txt', link: 'Map '.padEnd(300, 'M') };
  try {
    await page.route('**/api/view', async route => {
      const { name } = route.request().postDataJSON();
      if (!['memory_current', 'memory_items', 'topic_files', 'topic_links'].includes(name)) return route.continue();
      const response = await route.fetch();
      const json = await response.json();
      if (name === 'memory_current') json.title = long.page;
      for (const item of json.items ?? []) {
        if (name === 'memory_items') item.title = long.page.slice(0, 256);
        if (name === 'topic_files' && item.download) item.attachment.name = long.file;
        if (name === 'topic_links') item.title = item.topic_title = long.link;
      }
      await route.fulfill({ response, json });
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    const shelf = page.locator('.knowledge-shelf');
    for (const [kind, attr] of [['file', 'rail-file'], ['link', 'outcome-link'], ['page', 'page-id']]) {
      const tile = shelf.locator('a[data-' + attr + ']').first();
      const caption = tile.locator('.topic-pin-title');
      await caption.waitFor();
      assert.ok(await caption.evaluate(el => el.scrollHeight > el.clientHeight &&
        el.clientHeight <= 2 * parseFloat(getComputedStyle(el).lineHeight) + 1));
      await tile.click();
      const heading = shelf.locator('.topic-pin-panel:visible .topic-pin-heading');
      await heading.filter({ hasText: long[kind] }).waitFor();
      assert.ok(await shelf.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      if (phone) {
        await tile.scrollIntoViewIfNeeded();
        await tile.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true });
      } else await tile.click({ button: 'right' });
      await page.locator('.message-menu-list:visible .menu-heading').filter({ hasText: long[kind] }).waitFor();
      await page.keyboard.press('Escape');
      await tile.click();
      await heading.waitFor({ state: 'hidden' });
    }
    console.log(engine, width, '300-character page, file and link names');
  } finally { await page.close(); }
}

// Cross the 24-file read boundary with separate messages, so the initial
// exact total is larger than the number of loaded resources.
async function exactFiles(origin) {
  const topic = 'twenty-five-files';
  const attachment = i => ({ name: 'Report-' + i + '.txt', text: 'Inspection ' + i });
  committed(await control({ method: 'item_757', action: 'knowledge_topic_with_files', topic,
    attachments: [attachment(1)] }));
  for (let i = 2; i <= 25; i++) committed(await control({
    method: 'agent_message', sender: 'person', source: 'topic', topic_id: topic,
    operation_id: crypto.randomUUID(), body: 'Inspection ' + i, attachments: [attachment(i)],
  }));
  for (const width of [1440, 390]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const press = button => phone ? button.tap() : button.click();
      await press(page.getByRole('tab', { name: /^Knowledge/ }));
      const home = page.locator('.topic-knowledge-home');
      const files = home.locator('.knowledge-grid [data-rail-file]');
      const show = home.getByRole('button', { name: 'Show all 25', exact: true });
      const fewer = home.getByRole('button', { name: 'Show fewer', exact: true });
      for (const view of ['Newest', 'By kind']) {
        if (view === 'By kind') await press(home.getByRole('button', { name: view, exact: true }));
        await show.waitFor();
        assert.equal(await files.count(), phone ? 8 : 14);
        await press(show);
        await files.nth(24).waitFor();
        assert.equal(await files.count(), 25);
        assert.equal(await files.last().getAttribute('title'), 'Report-1.txt');
        assert.equal(await home.locator('.knowledge-files-next').isVisible(), false);
        await fewer.waitFor();
        if (view === 'By kind') {
          await page.mouse.move(1, 1);
          const adds = home.locator('.knowledge-add-tile');
          assert.deepEqual(await adds.evaluateAll(nodes => nodes.map(el => getComputedStyle(el).opacity)),
            phone ? ['1', '1', '1'] : ['1', '0', '1']);
        }
        await page.screenshot({ path: join(output, engine + '-' + width + '-files-' + (view === 'Newest' ? 'newest' : 'kind') + '.png'),
          fullPage: true, animations: 'disabled' });
        await press(fewer);
        await show.waitFor();
        assert.equal(await files.count(), phone ? 8 : 14);
      }
      console.log(engine, width, 'one press reveals all 25 files in each sort');
      if (!phone) {
        // Start again without the completed read. A narrower grid expands
        // to keep the focused tile, and must load the remaining file too.
        await page.reload();
        await page.locator('body[data-ready=true]').waitFor();
        await page.getByRole('tab', { name: /^Knowledge/ }).click();
        await show.waitFor();
        await files.nth(13).focus();
        await page.setViewportSize({ width: 390, height: 844 });
        await files.nth(24).waitFor();
        assert.ok(await files.nth(13).evaluate(el => el === document.activeElement));
        console.log(engine, 'narrowing keeps focus and reveals all 25 files');
      }
    } finally { await page.close(); }
  }
}

async function sparse(origin) {
  const topic = 'old-files';
  committed(await control({ method: 'item_757', action: 'knowledge_topic_with_files', topic,
    attachments: [{ name: 'Checklist.txt', text: 'Inspection pending.' }] }));
  await control({ method: 'item_757', action: 'knowledge_paged_files_gap', topic, count: 4100 });
  await control({ method: 'item_757', action: 'knowledge_resource_pages', topic, count: 21 });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(9500);
  try {
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    const home = page.locator('.topic-knowledge-home');
    await home.getByRole('button', { name: 'Show all 21+', exact: true }).click();
    await home.getByRole('button', { name: 'Check older messages', exact: true }).click();
    await home.locator('[data-rail-file]').waitFor();
    assert.equal(await home.locator('.knowledge-resource-count').textContent(), '· 22');
    report.push({ key: engine + '-edges', sparse: '21+ to 22', rights: await boundaries(page) });
    console.log(engine, '21+ to 22, all permissions and 0/1/14/15/300 links');
  } finally { await page.close(); }
}

try {
  const { origin, conversation } = await setup();
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper'])
    for (const name of ['topic', 'outcome', 'no-wikis-0', 'no-wikis-3']) {
      const key = [engine, width, look, name].join('-');
      const result = { key, errors: [] };
      const phone = width === 390;
      const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
        colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
      report.push(result);
      page.setDefaultTimeout(7000);
      page.on('pageerror', error => result.errors.push(error.message));
      const frame = label => page.screenshot({ path: join(output, key + '-' + label + '.png'), animations: 'disabled', fullPage: true });
      try {
        await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
        await page.goto(origin + '/?topic=' + (name === 'topic' ? 't1' : name === 'outcome' ? conversation : name));
        await page.locator('body[data-ready=true]').waitFor();
        await page.getByRole('tab', { name: /^Knowledge/ }).click();
        await check(page, name, result, phone, frame);
        assert.deepEqual(result.errors, []);
        console.log(key, result.total ?? 'OK');
      } catch (error) {
        result.failure = String(error);
        await frame('failure');
        console.error(key, (await page.locator('body').innerText()).slice(-480), result.errors);
        throw error;
      } finally { await page.close(); }
    }
  if (!before) {
    await exactFiles(origin);
    await sparse(origin);
    for (const width of [1440, 390]) await longNames(origin, width);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(output, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}

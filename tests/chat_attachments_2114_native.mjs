// Run from the checkout under test. Pass OUTPUT chromium|webkit [--before] [--smoke].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), smoke = flags.includes('--smoke');
const build = pencilBuild(['dossier-chat.mjs', 'stack-look.css', 'card-images.mjs', 'attachment-open.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness', '--other-person']);
const { control, exit, errors } = fixtureControl(child);
const reports = [];
let browser;

const filename = 'Harbor timetable and directions from the station to the eastern pier.txt';
const text = 'The last ferry returns at six.';
async function seed() {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic_id = 'harbor', peer = 'fixture-other-person', helper = 'fixture-planning-agent';
  await control({ method: 'navigation_topics', topics: [
    { id: topic_id, title: 'Ferry schedule', participants: [peer, agent, helper] },
  ] });
  async function commit(request) {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  }
  const root = await commit({ method: 'agent_message', topic_id, sender: agent, body: 'Harbor plans',
    whole_topic: true, read: true, post_args: { divergence_reason: 'Plan the trip.' } });
  const reply = (sender, body, attachments, recipient) => commit({
    method: 'agent_message', topic_id, sender, body, attachments, reply_to: root, read: true,
    ...(recipient && { addressees: [recipient], reply_without_quote: 'About the crossing.' }),
  });
  const photo = { name: 'Harbor.png', png: [720, 360] }, file = { name: filename, text };
  const ids = {
    own: await reply('person', 'Our route', [photo, file]),
    peer: await reply(peer, 'A second map', [file, photo]),
    agent: await reply(agent, '## Timetable\n\nBoard here.', [photo, file], actor),
    long: await reply(agent, Array.from({ length: 16 }, (_, i) => 'Crossing ' + (i + 1)).join('\n'), [photo, file], actor),
    outline: await reply(helper, 'Meet here', [file, photo], agent),
    picture: await reply('person', '', [photo]),
    files: await reply(peer, '', [file, { name: 'Pier.txt', text: 'East gate.' }]),
  };
  await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root, args: { level: 'open', view: 'chat' } });
  return { url: origin + '/?topic=' + topic_id, ids };
}

function inspect(node) {
  const rect = n => {
    if (!n) return null;
    const { left, right, top, bottom, width, height } = n.getBoundingClientRect();
    return { left, right, top, bottom, width, height };
  };
  const find = selector => node.querySelector(selector);
  const image = find('.card-images img');
  const style = n => getComputedStyle(n);
  const contrast = el => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
    const luminance = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
      .map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
      .reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
    paint(style(el.closest('.sent-file-tile')).backgroundColor);
    const bg = luminance();
    paint(style(el).color);
    const fg = luminance();
    return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
  };
  return { side: node.dataset.chatBubble, surface: rect(find('.chat-surface')), words: rect(find('.message-preview')),
    more: rect(find('.chat-more')), pictures: rect(find('.card-images')), image: rect(image),
    files: rect(find('.card-documents')), tiles: [...node.querySelectorAll('.sent-file-tile')].map(rect),
    contrast: [...node.querySelectorAll('.sent-file-tile :is(.file-name,.file-kind)')].map(contrast),
    natural: image && [image.naturalWidth, image.naturalHeight], fit: image && style(image).objectFit,
    whole: Boolean(find('.card-images[data-whole-pictures]')), overflow: node.scrollWidth - node.clientWidth };
}

function verifyRow(name, data, width) {
  const { side, surface, words, more, pictures, image, files, tiles, whole } = data;
  const human = !['agent', 'outline', 'long'].includes(name);
  const expected = ({ agent: 'peer', long: 'peer', picture: 'own', files: 'peer' })[name] ?? name;
  assert.equal(side, before ? undefined : expected, name);
  assert.equal(tiles.length, name === 'files' ? 2 : name === 'picture' ? 0 : 1);
  assert.equal(data.contrast.length, 2 * tiles.length);
  assert.ok(data.contrast.every(ratio => ratio >= 4.5), name + ' file label contrast');
  if (name !== 'files') {
    assert.ok(image && pictures);
    assert.deepEqual(data.natural, [720, 360]);
    assert.equal(whole, human);
    assert.equal(data.fit, human ? 'contain' : 'cover');
    if (human) {
      assert.ok(Math.abs(image.width - 2 * image.height) <= 1);
      assert.ok(image.width >= 120 && image.width <= 720, name + ' whole picture size');
    } else {
      assert.ok(Math.abs(image.width - image.height) < 1 && image.width >= 44 && image.width < 70);
    }
  }
  if (before) return;
  if (name === 'long') assert.ok(more && more.height > 0);
  if (name === 'files' || name === 'picture') assert.equal(words?.height ?? 0, 0, name + ' no empty caption');
  assert.ok(surface && surface.left >= 0 && surface.right <= width);
  assert.ok(data.overflow <= 1, name + ' card width');
  for (const box of [pictures, image, files, ...tiles].filter(Boolean)) {
    assert.ok(box.left >= surface.left && box.right <= surface.right + 1 &&
      box.top >= surface.top && box.bottom <= surface.bottom + 1, name + ' stays inside the bubble');
  }
  if (words?.height) assert.ok((pictures ?? files).top >= (more ?? words).bottom - 1, name + ' caption first');
  if (pictures && files) assert.ok(files.top >= pictures.bottom - 1, name + ' no overlap');
  for (const tile of tiles) assert.ok(tile.width >= 44 && tile.height >= 44);
  if (tiles.length > 1) assert.ok(tiles[1].left >= tiles[0].right || tiles[1].top >= tiles[0].bottom);
}

async function scene({ url, ids }, width, look, colorScheme) {
  const phone = width === 390, key = [engine, width, look, colorScheme].join('-');
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme });
  page.setDefaultTimeout(12000);
  const report = { key, errors: [], rows: {} };
  reports.push(report);
  page.on('pageerror', e => report.errors.push(e.message));
  const card = name => page.locator('#messages .message-card[data-id="' + ids[name] + '"]');
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(url);
    await page.locator('body[data-ready=true]').waitFor();
    await card('files').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    report.served = await verifyPencilBuild(page, build);
    if (before) await page.locator('.message-fold[data-id="' + ids.outline + '"] > .fold-line').click();
    await page.evaluate(() => document.fonts.ready);
    for (const name of Object.keys(ids)) {
      const row = card(name);
      await row.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
      if (name !== 'files') {
        await row.locator('.card-images img.image-thumb[src]').evaluate(image => image.decode());
        if (['own', 'peer', 'picture'].includes(name)) await row.locator('.card-image[data-picture-loaded]').waitFor();
      }
      await settle();
      const data = report.rows[name] = await row.evaluate(inspect);
      if (['peer', 'outline', 'long', 'files'].includes(name)) await page.screenshot({ path: join(out, key + '-' + name + '.png') });
      verifyRow(name, data, width);
      if (!before && name === 'long') {
        await row.locator('.chat-more').click();
        await settle();
        const expanded = report.expanded = await row.evaluate(inspect);
        verifyRow(name, expanded, width);
        assert.ok(expanded.words.height > data.words.height);
      }
    }
    const press = target => phone ? target.tap() : target.click();
    report.downloads = [];
    for (const name of ['peer', 'agent']) {
      const file = card(name).getByRole('button', { name: 'Open ' + filename + ' in a new tab', exact: true });
      await file.evaluate(n => n.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await settle();
      // On a phone the first tap on an unlit card selects it. Its file then opens.
      if (phone && !await card(name).evaluate(node => node.classList.contains('lit'))) {
        await file.tap();
        await page.locator('#messages .message-card.lit[data-id="' + ids[name] + '"]').waitFor();
        await settle();
      }
      const [tab] = await Promise.all([page.context().waitForEvent('page', { timeout: 12000 }), press(file)]);
      try {
        await tab.getByRole('heading', { name: filename, exact: true }).waitFor({ timeout: 12000 });
        const [saved] = await Promise.all([tab.waitForEvent('download', { timeout: 12000 }),
          press(tab.getByRole('link', { name: 'Download', exact: true }))]);
        assert.equal(saved.suggestedFilename(), filename);
        assert.equal(await readFile(await saved.path(), 'utf8'), text);
        report.downloads.push(name);
      } finally { await tab.close(); }
      await page.bringToFront();
    }
    const picture = card(colorScheme === 'light' ? 'own' : 'agent');
    await picture.evaluate(n => n.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await settle();
    await press(picture.locator('.card-images img.image-thumb'));
    const viewer = page.locator(phone ? '#image-page img' : '.image-window .floating-window-body img');
    await viewer.waitFor();
    report.viewer = await viewer.evaluate(async image => {
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    });
    assert.deepEqual(report.viewer, [720, 360]);
    assert.equal(await page.locator('#reader[open]').count(), 0);
    assert.deepEqual(report.errors, []);
    report.passed = true;
    console.log(key, 'passed');
  } catch (error) {
    report.error = error.stack;
    await page.screenshot({ path: join(out, key + '-error.png') }).catch(() => {});
    throw error;
  } finally { await page.close(); }
}

try {
  const fixture = await seed();
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  console.log(engine, browser.version());
  for (const width of smoke ? [390] : [390, 1280]) for (const look of smoke ? ['paper'] : ['paper', 'black'])
    for (const scheme of smoke ? ['light'] : ['light', 'dark']) await scene(fixture, width, look, scheme);
} finally {
  await writeFile(join(out, 'reports.json'), JSON.stringify(reports, null, 2));
  await browser?.close();
  child.stdin.end();
  assert.equal((await exit).code, 0, errors());
}

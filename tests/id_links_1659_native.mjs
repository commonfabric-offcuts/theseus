// Reader-scoped IDs against a disposable real server. Run with the checked
// Web checkout as cwd and an external output directory, engine and width.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [, , out, engine, widthArg, look] = process.argv;
const width = Number(widthArg), phone = width === 390, before = process.argv.includes('--before');
const label = [engine, width, look].join('-'), path = name => join(out, label + '-' + name);
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const build = pencilBuild(['links.mjs', 'message-format.mjs', 'message-menu.mjs', 'reader.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', fileURLToPath(new URL('./fixtures/ui_http.py', import.meta.url)),
  '--freshness', '--live', '--wiki-links-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const result = { label, before, reads: [], errors: [], opened: [] };
let browser, page, held = false;
const hold = 'id-links-1659';
try {
  const facts = await control({ method: 'ready' });
  const topic = 't-' + '7'.repeat(32), note = 'n-' + '2'.repeat(32);
  const short = id => id.slice(0, -24);
  await control({ method: 'topic_state', operation_id: 'links-title', topic_id: 't1', args: { title: 'Harbor' } });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Shore visits' },
    { id: 't-' + 'a'.repeat(32), title: 'First private label' },
    { id: 't-' + 'a'.repeat(31) + 'b', title: 'Second private label' }] });
  await control({ method: 'agent_page', operation_id: 'links-note', item_id: note, topic_id: 't1',
    title: 'Dock hours', body: 'Meet at the dock at ten.' });
  const wiki = await control({ method: 'wiki_fact_links_setup' });
  const unreadable = short((await control({ method: 'wiki_links_setup' })).private_page);
  const post = async (key, body, topic_id = 't1') => (await control({ method: 'agent_message', operation_id: key,
    sender: 'person', whole_topic: true, topic_id, body })).result.message_id;
  const named = await post('links-named', 'The boat leaves at noon.');
  await control({ method: 'stack_act', kind: 'stack.name', operation_id: 'links-name', sender: facts.actor,
    message_id: named, args: { name: 'Departure plan' } });
  const unnamed = await post('links-unnamed', 'The dock has a ramp.');
  const ids = [short(named), topic, short(note), short(wiki.wiki), short(wiki.page), short(wiki.main), unnamed];
  const names = ['Departure plan', 'Shore visits', 'Dock hours', 'Café visits', 'Nabi Cat Café', 'Nabi Cat Café', 'Message in Harbor'];
  const targets = ['?topic=t1&message=' + named, '?topic=' + topic, '?topic=t1&page=' + note, '?topic=t1&wiki=' + wiki.wiki,
    '?topic=t1&wiki=' + wiki.wiki + '&page=' + wiki.page, '?topic=t1#act=wiki-fact&choice=' + wiki.main, '?topic=t1&message=' + unnamed];
  const cardText = 'Trip notes\n\nSee (' + ids.join('), (') + ').';
  const source = await post('links-source', cardText);
  const plainText = 'Missing m-00000000, unreadable ' + unreadable + ' and ambiguous t-aaaaaaaa. Inside `n-11111111` or [m-33333333](?topic=t1) stays as written.\n\n```\nwiki-44444444\n```';
  const second = await post('links-second', 'Again ' + ids[0] + '. ' + plainText);
  if (before) {
    await control({ method: 'server_stop' });
    Object.assign(facts, await control({ method: 'server_start', web: resolve('web') }));
  }
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const newPage = async () => {
    if (page) await page.close();
    page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => result.errors.push(error.message));
    page.on('request', request => {
      if (!request.url().endsWith('/api/view')) return;
      const data = request.postDataJSON();
      if (data.name === 'id_links')
        result.reads.push({ ids: data.args.ids, priority: request.headers()['x-aim-read-class'] });
    });
  };
  if (!before) {
    await control({ method: 'read_hold', hold_id: hold, name: 'id_links', phase: 'callback', read_class: 'background', count: 1 });
    held = true;
  }
  const feed = facts.origin + '/?topic=t1';
  const card = id => page.locator('#messages [data-id="' + id + '"] .message-preview').first();
  let words, other, anchors;
  const shot = async name => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path(name + '.png'), animations: 'disabled' });
  };
  const open = async () => {
    await newPage();
    await page.goto(feed);
    words = card(source);
    other = card(second);
    anchors = words.locator('a[data-bare-id]');
    await words.waitFor();
    await page.locator('body[data-ready="true"]').waitFor();
    await words.scrollIntoViewIfNeeded();
  };
  await open();
  result.assets = await verifyPencilBuild(page, build);
  await shot('initial');
  if (before) {
    assert.equal(await anchors.count(), 0);
    assert.ok((await words.textContent()).includes(ids[0]));
    assert.equal(result.reads.length, 0);
  } else {
    assert.equal(await words.locator('a').count(), 0);
    assert.ok((await words.textContent()).includes(ids[0]));
    // Hold a selection across the asynchronous answer on the repeated ID.
    await other.evaluate((node, id) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) if (walker.currentNode.data === id) {
        getSelection().setBaseAndExtent(walker.currentNode, 0, walker.currentNode, id.length);
        return;
      }
      throw Error('No pending spelling');
    }, ids[0]);
    await control({ method: 'read_release', hold_id: hold });
    held = false;
    await anchors.nth(6).waitFor();
    assert.equal(await page.evaluate(() => getSelection().toString()), ids[0]);
    await page.evaluate(() => getSelection().removeAllRanges());
    await other.locator('a[data-bare-id]').waitFor();
    assert.ok((await other.textContent()).includes(unreadable));
    assert.equal(await other.locator('[title*="Restricted Survey"]').count(), 0);
    assert.equal(await other.locator('a').count(), 2);
    assert.equal(await other.locator('code a').count(), 0);
    assert.deepEqual(await anchors.allTextContents(), names);
    assert.deepEqual(await anchors.evaluateAll(all => all.map(a => a.title)), ids);
    assert.deepEqual(await anchors.evaluateAll(all => all.map(a => a.getAttribute('href'))), targets);
    assert.equal(result.reads.length, 1);
    assert.equal(result.reads[0].priority, 'background');
    assert.deepEqual(result.reads[0].ids.sort(), [...ids, 'm-00000000', unreadable, 't-aaaaaaaa'].sort());
    await shot('names');
    const copied = await anchors.first().evaluate(a => {
      const range = document.createRange(), selection = getSelection();
      range.setStart(a.firstChild, 1); range.setEnd(a.firstChild, 4);
      selection.removeAllRanges(); selection.addRange(range);
      const event = new Event('copy', { bubbles: true, cancelable: true }), data = {};
      Object.defineProperty(event, 'clipboardData', { value: { setData(type, text) { data[type] = text; } } });
      a.dispatchEvent(event); selection.removeAllRanges();
      return data['text/plain'];
    });
    assert.equal(copied, ids[0]);
    result.copied = copied;
    for (const i of [0, 1, 2, 3, 4, 5, 6]) {
      if (i) await open();
      const a = anchors.nth(i);
      if (phone) await a.tap();
      else if (i % 2) { await a.focus(); await page.keyboard.press('Enter'); }
      else await a.click();
      if (i === 0 || i === 6) {
        await page.locator('#reader[open] #source-body').getByText(i ? 'The dock has a ramp.' : 'The boat leaves at noon.').waitFor();
      } else if (i === 2) await page.locator('dialog.notebook-sheet-dialog[open]').waitFor();
      else if (i === 5) await page.locator('[aria-label="Fact card"]').filter({ hasText: 'See Places first.' }).first().waitFor();
      else await page.waitForURL(facts.origin + '/' + targets[i]);
      result.opened.push(ids[i]);
      if (i === 0) await shot('destination');
    }
    if (!phone) {
      await newPage();
      await page.goto(feed + '&message=' + source);
      const inReader = page.locator('#reader[open] #source-body a[data-bare-id]');
      await inReader.nth(6).waitFor();
      await inReader.first().scrollIntoViewIfNeeded();
      const points = await inReader.first().evaluate(async a => {
        await document.fonts.ready;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const point = (node, offset) => {
          const range = document.createRange();
          range.setStart(node, offset); range.setEnd(node, offset + 1);
          const b = range.getBoundingClientRect();
          return { x: b.left + 1, y: b.top + b.height / 2 };
        };
        return [point(a.previousSibling, 0), point(a.firstChild, 4)];
      });
      await page.mouse.move(points[0].x, points[0].y);
      await page.mouse.down();
      await page.mouse.move(points[1].x, points[1].y, { steps: 12 });
      await page.mouse.up();
      result.drag = await page.evaluate(() => getSelection().toString());
      assert.match(result.drag, /^See \(Depa/);
      await page.locator('#quote-selection').click();
      result.quote = await page.locator('#writing-body').inputValue();
      assert.equal(result.quote, '> See (' + ids[0] + '\n\n');
      await shot('quote');
    }
    assert.deepEqual(result.errors, []);
  }
  console.log(label, before ? 'control' : 'candidate', 'passed');
} catch (error) {
  result.failure = String(error);
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path('failure.png') });
    console.error((await page.locator('body').innerText()).slice(-750));
  }
  throw error;
} finally {
  if (held) await control({ method: 'read_release', hold_id: hold });
  await browser?.close();
  fixture.stdin.end();
  result.fixtureExit = await exit;
  await writeFile(path('report.json'), JSON.stringify(result, null, 2));
  assert.equal(result.fixtureExit.code, 0, errors());
}

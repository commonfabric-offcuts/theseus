// Run from either checkout, passing chromium|webkit, an evidence folder and optional "base".
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [engine, out, side = 'candidate'] = process.argv.slice(2);
const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-edit.mjs', 'card-reading.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = { side, engine, errors: [], checks: [] };
const body = 'The garden gate is open.';
let browser, page;
const assertCommitted = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const frame = name => page.screenshot({ path: out + '/' + name + '.png', caret: 'initial' });
const passed = line => { report.checks.push(line); console.log(engine, line); };

// Use actual glyphs and hit targets. The mock coordinates in the unit tests
// cannot distinguish a line box from the rendered characters inside it.
async function wordPoint(words, offset = 6) {
  await words.scrollIntoViewIfNeeded();
  return words.evaluate(async (host, at) => {
    // An arriving design font can move the entire line between measuring
    // the glyph and checking the hit target beside it in WebKit.
    await host.ownerDocument.fonts.ready;
    const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      if (!node.data.includes('garden')) continue;
      const range = document.createRange();
      range.setStart(node, at); range.setEnd(node, at + 1);
      const r = range.getBoundingClientRect();
      return { x: r.left + 1, y: r.top + r.height / 2 };
    }
    throw Error('Missing garden text');
  }, offset);
}
async function emptyPoint(host, y, direct) {
  return host.evaluate((node, { y, direct }) => {
    const r = node.getBoundingClientRect();
    for (let x = Math.floor(r.right - 3); x > r.left + r.width / 2; x -= 2) {
      const hit = document.elementFromPoint(x, y);
      if (direct ? hit === node : node.contains(hit)) return { x, y };
    }
    throw Error('No empty space beside text in ' + (node.id || node.className));
  }, { y, direct });
}
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  const topic = 'garden-plans';
  (await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Garden plans' }] })).forEach(assertCommitted);
  async function post(name, sender = 'person', args = {}, extra = {}) {
    return assertCommitted(await control({ method: 'agent_message', operation_id: 'garden-' + name, sender,
      topic_id: topic, join: true, whole_topic: true, read: true, body, ...extra,
      post_args: { ...(!args.reply_to && { divergence_reason: 'Separate garden notes.' }), ...args } })).message_id;
  }
  const design = { family: 'telegram', face: 'special-elite', crop: 'photo', loudness: 1, seed: 42,
    palette: { ground: '#eee2c5', ink: '#281f16', accent: '#823426' } };
  const telegram = await post('telegram', 'person', { design });
  const feed = await post('feed');
  const root = await post('root', agent, {}, { body: 'Who will open the gate?' });
  const reply = await post('reply', 'person', { reply_to: root });
  const other = await post('other', agent);
  const waiting = await post('ask', 'person', { intent: 'ask', addressees: [agent] });
  const linkBody = 'The [garden](https://example.org) gate is open.';
  const linked = await post('link', 'person', {}, { body: linkBody });
  const linkedTelegram = await post('linked-telegram', 'person', { design }, { body: linkBody });
  const picture = await post('picture', 'person', {}, { whole_topic: false, source: 'topic', attachments: [{ name: 'Garden.png', png: [96, 50] }] });
  assertCommitted(await control({ method: 'agent_react', sender: agent, message_id: picture,
    operation_id: 'garden-reaction', emoji: '🚀' }));
  assertCommitted(await control({ method: 'stack_act', sender: actor, operation_id: 'garden-open',
    kind: 'stack.level', message_id: root, args: { level: 'open' } }));
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  let field, opens = 0;
  const card = id => page.locator('#messages .message-card[data-id="' + id + '"]');
  const go = async (suffix = '') => {
    // Start each surface in a fresh page to avoid interrupting background
    // reads in the previous document during WebKit navigation.
    await page?.close();
    page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => report.errors.push(error.stack || error.message));
    page.on('request', request => {
      if (request.url().endsWith('/api/command') && request.postDataJSON()?.kind === 'message.edit_open') opens++;
    });
    await page.goto(origin + '/?topic=' + topic + suffix);
    await page.locator('body[data-ready=true]').waitFor();
    field = page.locator('.message-edit-field:visible');
  };
  const dbl = p => page.mouse.dblclick(p.x, p.y);
  const noEdit = async count => {
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    assert.equal(await field.count(), 0);
    assert.equal(opens, count);
  };
  const selection = () => field.evaluate(el => [el.value, el.selectionStart, el.selectionEnd, el === document.activeElement]);
  const finish = async () => {
    if (await page.locator('#reader[open]').count()) await page.locator('#message-edit [data-act=cancel]').click();
    else await field.press('Escape');
    await field.waitFor({ state: 'hidden' });
  };
  await go();
  report.served = await verifyPencilBuild(page, build);
  for (const [name, id, suffix] of [['telegram', telegram, ''], ['feed', feed, ''], ['stack', reply, '&message=' + reply + '&land=dossier'],
    ['waiting', waiting, ''], ['reader', feed, '&message=' + feed], ['telegram-reader', telegram, '&message=' + telegram]]) {
    if (name !== 'telegram') await go(suffix);
    const reader = name.endsWith('reader');
    const host = reader ? page.locator('#reader[open]') : card(id);
    const source = reader ? host.locator('#source-body') : host;
    const words = id === telegram ? source.locator(':scope > .designed-card[data-family="telegram"] [data-designed-words]')
      : reader ? source : host.locator(':scope > .message-preview');
    await words.waitFor();
    if (name === 'stack') assert.ok(await host.evaluate(el => Boolean(el.closest('.reply-stack'))));
    if (name === 'waiting') await host.locator('.reply-wait .waiting-silence').waitFor();
    const target = async kind => {
      if (kind === 'line') {
        const wait = host.locator(':scope > .reply-wait');
        await wait.scrollIntoViewIfNeeded();
        const box = await wait.boundingBox();
        return emptyPoint(wait, box.y + box.height / 2, true);
      }
      if (kind === 'pane') {
        const pane = host.locator('.reading-pane');
        return pane.evaluate(node => {
          const box = node.getBoundingClientRect();
          // Some layouts give the entire pane to the source article.
          for (const y of [box.top + 6, box.top + box.height / 2]) {
            const x = box.left + 16;
            const hit = document.elementFromPoint(x, y);
            if (hit === node || hit?.id === 'source-body') return { x, y };
          }
          throw Error('Reader padding did not belong to the source');
        });
      }
      const p = await wordPoint(words);
      if (kind === 'margin') return emptyPoint(source.locator('.designed-telegram'), p.y, true);
      return kind === 'word' ? p : emptyPoint(kind === 'padding' ? host : words, p.y, kind === 'padding');
    };
    const kinds = ['beside', reader ? 'pane' : 'padding'];
    if (id === telegram) kinds.push('margin');
    if (name === 'waiting') kinds.push('line');
    const expected = [body, body.length, body.length, true];
    if (side !== 'base' || name === 'telegram') {
      if (reader) await host.locator('#reader-menu').click();
      else if (name === 'telegram') {
        await host.locator(':scope > .message-author').hover();
        await page.locator('.message-bar:visible [data-act=more]').click();
      } else await words.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
      await field.waitFor();
      assert.deepEqual(await selection(), expected);
      await finish();
    }
    for (const kind of kinds) {
      const before = opens, p = await target(kind);
      await page.mouse.click(p.x, p.y);
      await noEdit(before);
      await dbl(p);
      if (side === 'base') {
        await noEdit(before);
        await page.evaluate(() => window.getSelection()?.removeAllRanges());
      } else {
        await field.waitFor();
        assert.deepEqual(await selection(), expected, name + ' ' + kind);
        assert.equal(opens, before + 1);
        await frame(name + '-' + kind);
        await finish();
      }
      passed(name + ' ' + kind + (side === 'base' ? ' stayed closed' : ' matched Edit'));
    }
    if (side === 'base') {
      if (name === 'telegram') {
        const before = opens;
        await dbl(await target('word'));
        await noEdit(before);
        passed('telegram words stayed closed despite More → Edit');
      }
      await frame('before-' + name);
      continue;
    }
    const before = opens;
    await dbl(await target('word'));
    await field.waitFor();
    assert.deepEqual(await selection(), [body, 4, 10, true]);
    assert.equal(opens, before + 1);
    await frame(name + '-word');
    await finish();
    passed(name + ' double-click selected garden');
    const p = await target('word');
    await page.mouse.click(p.x, p.y);
    await field.waitFor();
    assert.deepEqual(await selection(), [body, 6, 6, true]);
    await finish();
    passed(name + ' single click kept the caret');
  }
  await go();
  const before = opens;
  const words = card(feed).locator(':scope > .message-preview');
  const start = await wordPoint(words, 4), end = await wordPoint(words, 10);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
  await noEdit(before);
  assert.equal(await page.evaluate(() => getSelection().toString()), 'garden');
  await page.evaluate(() => getSelection().removeAllRanges());
  for (const link of [card(linked).locator('.message-preview a'), card(linkedTelegram).locator('.designed-card a')]) {
    await link.evaluate(el => { window.presses = 0; el.addEventListener('click', event => { event.preventDefault(); window.presses++; }); });
    await link.dblclick();
    assert.equal(await page.evaluate(() => window.presses), 2);
    await noEdit(before);
  }
  await card(telegram).getByRole('button', { name: 'See the plain message' }).click();
  await card(telegram).locator(':scope > .message-preview').waitFor();
  await noEdit(before);
  passed('plain and designed links and the plain-message toggle kept their actions');
  const mark = card(waiting).locator('.reply-wait .waiting-silence');
  await mark.click();
  await page.getByRole('menuitem', { name: 'Silence' }).waitFor();
  await page.keyboard.press('Escape');
  await noEdit(before);
  const foreign = card(other).locator(':scope > .message-preview');
  const p = await wordPoint(foreign);
  await dbl(await emptyPoint(foreign, p.y, false));
  await noEdit(before);
  passed('drag, link, Silence button and another author kept their actions');
  await go('&message=' + reply + '&land=dossier');
  const byline = card(reply).locator(':scope > .message-author');
  await byline.hover();
  await page.locator('.message-bar:visible [data-act=more]').click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  for (const target of [byline, card(reply).locator('.message-folded:visible')]) {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON()?.kind === 'message.fold'),
      target.click(),
    ]);
    assertCommitted(await response.json());
  }
  await card(reply).locator(':scope > .message-preview').waitFor();
  await noEdit(before);
  passed('More, header fold and reopen kept their actions');
  await go();
  const chip = card(picture).locator('.message-reactions [data-emoji="🚀"]');
  await chip.dblclick();
  await noEdit(before);
  await card(picture).locator('.card-image img').first().click();
  await page.locator('.image-window .floating-window-body img').first().waitFor();
  await noEdit(before);
  passed('reaction chip stayed read-only and the image opened its viewer');
  assert.deepEqual(report.errors, []);
} catch (error) {
  if (page) await frame('failure').catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(out + '/results.json', JSON.stringify(report, null, 2));
  assert.equal(ended.code, 0);
}

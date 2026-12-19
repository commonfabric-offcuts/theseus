// Item 1375. Real pointer, keyboard and touch against an isolated Core.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const checks = [], order = ['reply', 'update', 'archive', 'menu', 'keep'];
const title = 'Workshop plans and notes for Friday '.repeat(10).slice(0, 300).trimEnd().padEnd(300, '.');
const savedName = title.slice(0, 200).trimEnd();

async function seed(topic, agent, actor, bare, compact) {
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plans' }] });
  let serial = 0;
  const commit = async request => {
    const receipt = await control({ sender: agent, operation_id: topic + '-' + ++serial, ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = { method: 'agent_message', topic_id: topic, read: true, whole_topic: true };
  if (compact) {
    const peer = 'fixture-reviewing-agent';
    await commit({ ...post, sender: peer, join: true, body: 'Ready to review.',
      post_args: { divergence_reason: 'Workshop review.', intent: 'tell', addressees: [actor] } });
    const { message_id } = await commit({ ...post, join: true, body: 'Check the signs.',
      post_args: { divergence_reason: 'Separate check.', intent: 'tell', addressees: [peer] } });
    await commit({ ...post, sender: peer, body: 'Checked.',
      post_args: { reply_to: message_id, reply_without_quote: 'Sign check.', intent: 'tell', addressees: [agent] } });
    return { id: message_id };
  }
  // An agent's separate opening already has a cover from its reason.
  const { message_id } = await commit({ ...post, sender: actor, body: 'Meet at the workshop.' });
  await commit({ ...post, join: true, body: 'I will bring the signs.',
    post_args: { intent: 'tell', addressees: [actor], reply_to: message_id, reply_without_quote: 'Workshop supplies.' } });
  await commit({ method: 'stack_act', kind: 'stack.name', message_id, args: { name: savedName } });
  const cover = stands => commit({ method: 'stack_act', kind: 'stack.cover', message_id, args: { nature: 'Tracking', stands } });
  const revision = bare ? 0 : (await cover('The signs are ready.')).cover_revision;
  return { id: message_id, cover, revision };
}

function measure(section) {
  const tab = section.querySelector('.stack-head-card > .stack-head').getBoundingClientRect();
  const name = section.querySelector('.stack-name'), box = name.getBoundingClientRect();
  const tools = [...section.querySelectorAll(':scope > .stack-tools > button')].filter(b => b.getClientRects().length).map(b => {
    const { left, right, top, bottom, width, height } = b.getBoundingClientRect();
    return { tool: b.dataset.tool, left, right, width, height, opacity: getComputedStyle(b).opacity,
      hit: b.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)) };
  });
  return { length: name.textContent.length, nameWidth: box.width, titleRight: box.right, tabRight: tab.right, tools };
}

async function check(browser, { origin, agent, actor, instance_id }, width, look, from) {
  const compact = from === 'compact';
  const key = [width, look, from].join('-'), phone = width === 390, bare = from === 'bare' || compact;
  const result = { key, errors: [] };
  checks.push(result);
  const { id, cover, revision } = await seed('refresh-' + key, agent, actor, bare, compact);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  try {
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => result.errors.push(e.message));
    await page.addInitScript(({ look, savedName, title, coordination }) => {
      if (coordination) sessionStorage.setItem(coordination, 'true');
      localStorage.setItem('theseus-look', look);
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (window.blockRefresh && key.startsWith('aim-next-cover-refresh:')) throw Error('Storage unavailable');
        return set.call(this, key, value);
      };
      const send = window.fetch;
      window.sends = [];
      window.fetch = async function (input, init) {
        if (String(input).endsWith('/api/command') && typeof init?.body === 'string') {
          const request = JSON.parse(init.body);
          if (request.kind === 'stack.cover_refresh') {
            window.sends.push(request);
            await new Promise(resolve => { window.releaseRefresh = resolve; });
          }
        }
        const response = await send.call(this, input, init);
        // Core accepts at most 200 characters. Also stress the real renderer
        // with a 300-character name in the fixture's read responses only.
        if (!String(input).endsWith('/api/view')) return response;
        // Reproduce an older exchange from before agent openings supplied
        // covers. Only this read fixture changes, and its send is blocked.
        if (coordination && response.ok) {
          const body = JSON.parse(await response.text(), (key, value) =>
            key === 'cover' ? null : key === 'cover_revision' ? 0 : value);
          return new Response(JSON.stringify(body), { status: response.status, headers: response.headers });
        }
        if (!title) return response;
        const body = (await response.text()).replaceAll(JSON.stringify(savedName), JSON.stringify(title));
        return new Response(body, { status: response.status, headers: response.headers });
      };
    }, { look, savedName, title: from === 'header' ? title : null,
      coordination: compact && JSON.stringify(['theseus-coordination', instance_id, actor]) });
    await page.goto(origin + '/?topic=refresh-' + key);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    const section = page.locator('#messages > .reply-stack[data-dossier="' + id + '"]');
    const tools = section.locator(':scope > .stack-tools'), update = tools.locator('[data-tool=update]');
    const corner = section.locator(':scope > .dossier-cover .cover-refresh-glyph');
    const press = node => phone ? node.tap() : node.click();
    const show = async () => {
      await tools.evaluate(el => el.scrollIntoView({ block: 'center' }));
      if (!phone) await tools.locator('[data-tool=menu]').hover();
      else if (await update.evaluate(b => getComputedStyle(b).opacity !== '1')) {
        if (compact) await section.locator(':scope > .stack-toggle').focus();
        else if (bare) await section.locator(':scope > .stack-toggle').tap();
        else await section.locator(':scope > .dossier-cover').tap({ position: { x: 8, y: 12 } });
      }
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    };
    await section.waitFor();
    if (compact) assert.equal(await section.getAttribute('data-compact'), 'true');
    await show();
    const layout = result.layout = await section.evaluate(measure);
    await page.screenshot({ path: join(out, key + '.png') });
    if (!compact) assert.equal(layout.length, from === 'header' ? title.length : savedName.length);
    assert.deepEqual(layout.tools.map(b => b.tool), order);
    assert.ok(layout.nameWidth > 10 && layout.titleRight <= layout.tabRight &&
      (compact ? layout.titleRight : layout.tabRight) <= layout.tools[0].left);
    for (const [i, b] of layout.tools.entries()) {
      assert.ok(b.hit && b.opacity === '1' && b.left >= 0 && b.right <= width, JSON.stringify(b));
      if (i) assert.ok(layout.tools[i - 1].right <= b.left);
      if (phone) assert.ok(b.width >= 44 && b.height >= 44);
    }
    const idle = 'Ask the writer to refresh this cover';
    assert.equal(await update.getAttribute('aria-label'), bare ? 'Ask for a cover' : idle);
    if (!bare) assert.equal(await corner.getAttribute('aria-label'), idle);
    if (!phone) {
      await page.mouse.move(1, 1);
      await tools.locator('[data-tool=reply]').focus();
      const tabs = result.tabs = [];
      for (const reverse of [false, true]) {
        for (const tool of (reverse ? [...order].reverse() : order).slice(1)) {
          await page.keyboard.press((reverse ? 'Shift+' : '') + (engine === 'webkit' ? 'Alt+Tab' : 'Tab'));
          tabs.push(await page.evaluate(() => document.activeElement.dataset.tool));
          assert.equal(tabs.at(-1), tool, 'keyboard order ' + tabs.join(', '));
        }
      }
    }
    const source = from === 'corner' ? corner : update;
    const activate = async () => {
      await show();
      if (!phone && from === 'header') {
        await page.mouse.move(1, 1);
        await update.press('Enter');
      }
      else {
        if (!phone && from === 'corner') await section.locator(':scope > .dossier-cover').hover({ position: { x: 8, y: 12 } });
        await press(source);
      }
    };
    await page.evaluate(() => { window.blockRefresh = true; });
    await activate();
    const error = section.locator('.cover-refresh-status:not(:empty)');
    await error.waitFor();
    assert.equal(await error.count(), 1);
    assert.match(await error.textContent(), /Nothing was sent/);
    assert.equal(await page.evaluate(() => window.sends.length), 0);
    if (compact) {
      assert.equal(await section.getAttribute('data-compact'), 'true');
      const title = await section.locator('.stack-head-card > .stack-head').boundingBox();
      const bar = await tools.boundingBox(), warning = await error.boundingBox();
      result.boxes = { title, bar, warning };
      assert.ok(warning.y >= Math.max(title.y + title.height, bar.y + bar.height), JSON.stringify(result.boxes));
      assert.ok((await section.evaluate(measure)).tools.every(b => b.opacity === '1' && b.hit));
      await page.screenshot({ path: join(out, key + '-error.png') });
      result.passed = true;
      console.log(key, 'passed');
      return;
    }
    await page.evaluate(() => { window.blockRefresh = false; });
    await activate();
    await page.waitForFunction(() => Boolean(window.releaseRefresh));
    assert.equal(await error.count(), 0);
    assert.equal(await update.isDisabled(), true);
    assert.equal(await update.getAttribute('aria-label'), 'Requesting an update');
    if (!bare) {
      assert.equal(await corner.getAttribute('aria-label'), 'Requesting an update');
      assert.equal(await corner.getAttribute('aria-disabled'), 'true');
    }
    const receipt = page.waitForResponse(r => r.url().endsWith('/api/command') &&
      r.request().postDataJSON()?.kind === 'stack.cover_refresh');
    await page.evaluate(() => window.releaseRefresh());
    const answer = await (await receipt).json();
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    await page.waitForFunction(id => {
      const b = document.querySelector('[data-dossier="' + id + '"] .stack-tools [data-tool=update]');
      return b?.getAttribute('aria-disabled') === 'true' && /^(Asked|Awaiting) /.test(b.getAttribute('aria-label'));
    }, id);
    result.pending = await update.getAttribute('aria-label');
    if (!phone && from === 'header') {
      assert.ok(await update.evaluate(b => b === document.activeElement && getComputedStyle(b).opacity === '1'));
      await page.keyboard.press('Space');
      await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.tool), 'archive');
    }
    if (!bare) assert.equal(await corner.getAttribute('aria-label'), result.pending);
    const sends = await page.evaluate(() => window.sends);
    assert.equal(sends.length, 1);
    assert.deepEqual(sends[0].target, { message_id: id });
    assert.equal(sends[0].expected.cover_revision, revision);
    await show();
    await page.screenshot({ path: join(out, key + '-pending.png') });
    await cover('The signs are at the workshop.');
    await tools.locator('[data-tool=update][aria-disabled=false]').waitFor();
    assert.equal(await update.getAttribute('aria-label'), idle);
    assert.equal(await corner.getAttribute('aria-label'), idle);
    assert.deepEqual(result.errors, []);
    result.passed = true;
    console.log(key, 'passed');
  } catch (error) {
    result.failure = error.stack;
    await page.screenshot({ path: join(out, key + '-failure.png') });
    throw error;
  } finally { await page.close(); }
}
let browser;
try {
  const facts = await control({ method: 'ready' });
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['black', 'paper']) await check(browser, facts, 390, look, 'compact');
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    for (const from of ['header', 'corner', 'bare']) await check(browser, facts, width, look, from);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify(checks, null, 2));
}

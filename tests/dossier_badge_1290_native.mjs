import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const [out, only] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];

function measure(stack) {
  return stack.evaluate(section => {
    const box = element => {
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      const x = (left + right) / 2, y = (top + bottom) / 2;
      const hit = document.elementFromPoint(x, y);
      return { left, right, top, bottom, width, height, x, y, hit: element.contains(hit),
        target: hit?.closest('[data-tool]')?.dataset.tool ?? hit?.className };
    };
    const tab = section.querySelector('.stack-head-card > .stack-head');
    const badge = tab?.querySelector('.stack-new-action');
    const tools = Array.from(section.querySelectorAll(':scope > .stack-tools > button'))
      .filter(b => b.getClientRects().length && getComputedStyle(b).opacity === '1');
    return {
      tab: tab?.getClientRects().length ? box(tab) : null, badge: badge && box(badge),
      count: tab?.querySelector('.stack-count') ? box(tab.querySelector('.stack-count')) : null,
      words: badge?.textContent,
      tools: Object.fromEntries(tools.map(b => [b.dataset.tool, box(b)])),
    };
  });
}

async function check(browser, engine, width, look, action, touch, origin, actor, agent) {
  const key = [engine, width, look, touch ? 'touch' : 'mouse', action].join('-'), phone = width < 761;
  const topic = 'badge-' + key;
  const result = { key, pageErrors: [] };
  results.push(result);
  const [opening] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plans' }] });
  let serial = 0;
  const commit = async request => {
    const receipt = await control({ ...request, operation_id: topic + '-' + ++serial });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = async (sender, body, parent) => (await commit({
    method: 'agent_message', topic_id: topic, sender, body, read: true, whole_topic: true, join: !parent,
    post_args: {
      ...(parent ? { reply_to: parent, reply_without_quote: 'Continue planning.' }
        : { divergence_reason: 'A separate workshop.' }),
      ...(sender === agent ? { intent: 'tell', addressees: [actor] } : {}),
    },
  })).message_id;
  const root = await post(agent, 'Meet in Maple.');
  const own = await post(actor, 'The signs arrive by courier.', root);
  // Star replies so the edited opening stays behind the Record. Starring
  // the opening itself exposes it and clears New as soon as it is read.
  const first = await post(agent, 'Equipment list 0', root);
  if (action === 'reply') {
    for (const id of [first, own]) await commit({ method: 'stack_act', sender: actor,
      kind: 'message.star', message_id: id, args: { starred: true } });
  }
  // A paged dossier shows the longer “replies shown” count next to the badge.
  for (let i = 1; i < 16; i++) await post(agent, 'Equipment list ' + i, root);
  await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
    args: { nature: 'Tracking', stands: 'Workshop plans and notices.' } });

  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: phone,
    colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    page.on('pageerror', error => result.pageErrors.push(error.message));
    page.setDefaultTimeout(6000);
    const press = ({ x, y }) => touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    const frame = id => page.locator('#messages > .reply-stack[data-dossier="' + id + '"]');
    const stack = frame(root);
    const badge = stack.locator('.stack-head .stack-new-action');
    const bar = section => section.locator(':scope > .stack-tools');
    async function show(section) {
      await bar(section).evaluate(el => el.scrollIntoView({ block: 'center' }));
      if (!touch) await bar(section).locator('[data-tool=menu]').hover();
      else if (section === stack) await stack.locator(':scope > .dossier-cover').tap({ position: { x: 8, y: 12 } });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    function checkTools(tools) {
      const entries = Object.entries(tools);
      for (const [i, [name, box]] of entries.entries()) {
        assert.ok(box.hit && box.left >= 0 && box.right <= width, name + ' center and bounds');
        if (touch) assert.ok(box.width >= 44 && box.height >= 44, name + ' touch area');
        if (i) assert.ok(entries[i - 1][1].right <= box.left, name + ' does not overlap');
      }
    }
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await stack.waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    const record = stack.locator(':scope > .stack-record-toggle');
    if (!await record.isVisible()) {
      const toggle = stack.locator(':scope > .stack-toggle');
      if (touch) await toggle.tap(); else await toggle.click();
    }
    await record.waitFor();
    const edit = await commit({ method: 'agent_edit', message_id: root, sender: agent, revision: 1, body: 'Meet in Birch.' });
    assert.equal(edit.unread_again, 1);
    await badge.waitFor();
    const before = await measure(stack);
    await show(stack);
    const m = result.unread = await measure(stack);
    await page.screenshot({ path: join(out, key + '.png') });
    if (action === 'reply') assert.match(await stack.locator('.stack-tab-details .stack-star').innerText(), /2/);
    assert.ok(m.badge?.hit, 'badge center intercepted by ' + m.badge?.target);
    assert.ok(m.badge.left >= m.tab.left && m.badge.right <= m.tab.right, 'the badge fits the tab');
    if (touch && width === 320) {
      assert.equal(m.tab.height, before.tab.height, 'revealing tools keeps the tab height');
      assert.ok(m.count.hit && m.count.width >= 44 && m.count.height >= 44, 'the count has its own touch target');
      assert.ok(m.count.bottom <= m.badge.top + 1, 'New sits below the count');
      for (const tool of Object.values(m.tools)) {
        assert.ok(tool.left >= m.tab.left && tool.right <= m.tab.right &&
          tool.top >= m.badge.bottom - 1 && tool.bottom <= m.tab.bottom + 1,
          'the tools have a separate row below New inside the tab');
      }
    } else assert.ok(m.tab.right <= m.tools.reply.left, 'the tab stays clear of Reply');
    if (touch) assert.ok(m.badge.width >= 44 && m.badge.height >= 44, 'badge touch area');
    assert.deepEqual(Object.keys(m.tools), ['reply', 'update', 'archive', 'menu', 'keep']);
    checkTools(m.tools);
    await press(action === 'new' ? m.badge : m.tools.reply);
    if (action === 'new') {
      await page.waitForFunction(id => document.activeElement?.dataset.id === id, root);
      await badge.waitFor({ state: 'hidden' });
      await stack.getByText('Meet in Birch.', { exact: true }).first().waitFor();
    } else {
      await stack.locator(phone ? '[data-id="' + root + '"] .card-reply-composer textarea:focus' : '.cover-ask-field:focus').waitFor();
      await page.keyboard.press('Escape');
    }

    // An unframed human opening has no tab. Its actions share the byline.
    const single = frame(opening.result.message_id);
    await show(single);
    assert.equal(await single.getAttribute('data-unframed'), 'true');
    result.single = await measure(single);
    assert.equal(result.single.tab, null);
    if (touch) assert.deepEqual(Object.keys(result.single.tools), ['reply', 'menu']);
    checkTools(result.single.tools);
    await press(result.single.tools.reply);
    await single.locator('.card-reply-composer textarea:focus').waitFor();
    assert.deepEqual(result.pageErrors, []);
    result.passed = true;
  } catch (error) {
    result.failure = error.stack;
    await page.screenshot({ path: join(out, key + '-failure.png') }).catch(() => {});
  } finally { await page.close(); }
  console.log(key, result.failure?.split('\n')[0] ?? 'passed');
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  for (const engine of ['chromium', 'webkit']) {
    const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of [390, 320, 375, 1440]) for (const look of ['black', 'paper']) {
        if (only && only !== width + '-' + look) continue;
        for (const touch of width === 1440 ? [true, false] : [true]) for (const action of ['new', 'reply']) {
          await check(browser, engine, width, look, action, touch, origin, actor, agent);
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  assert.equal(ended.code, 0, errors());
}
assert.ok(results.length && results.every(r => r.passed), 'See ' + join(out, 'results.json'));

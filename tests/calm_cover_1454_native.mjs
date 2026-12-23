// node tests/calm_cover_1454_native.mjs OUT chromium|webkit [--before|--retry-links]
// For the control run, invoke this file from the clean base checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium', ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const build = pencilBuild(['dossier-cover.mjs', 'cover-sections.mjs', 'message-windows.mjs', 'stack-look.css']);
const title = 'North ridge and south loop tiles are rebuilt.';
const stands = title + ' Two tiles still show the old bridge. I need your call on the detour signs before I export the last batch.';
const question = 'Should the detour signs point to the east trail or the creek path?';
const current = 'Redraw the two bridge tiles';
const long = ('The maintenance crew is surveying the bridge and checking every detour marker before the first hikers arrive '.repeat(3)).slice(0, 299) + '.';
const how = step => ['| Step | State |', '| --- | --- |', '| Export the north ridge tiles | done |',
  '| Export the south loop tiles | done |', '| ' + step + ' | now |', '| Publish the full map | next |'].join('\n');
const samples = {
  build: { nature: 'Build', stands, sections: {
    why: 'Visitors use the map to plan their loop. The old road sends them to a closed crossing.',
    how: how(current), when: 'The ridge reopens Saturday at 8 AM. Tiles should be live by Friday evening.',
    who: 'The map team owns the tiles. The ranger station signs off on the detour.',
    where: 'Map tiles live in the trail map Notebook page and on the visitor kiosk.' } },
  fix: { nature: 'Fix', stands: 'We found the missing bridge signs. Two trail markers still point west.',
    sections: { how: how('Check the route with the ranger'), what: 'Point both markers toward the east trail.' } },
  tracking: { nature: 'Tracking', stands: 'First two weeks are in: 1,240 visitors, mostly on the north ridge.',
    sections: { when: 'The next count arrives Monday.', log: 'The ranger counted both entrances.' } },
  status: { nature: 'Build', stands: long + ' Keep this sentence in the full status.' },
  step: { nature: 'Build', stands: title, sections: { how: how(long) } },
  table: { nature: 'Build', stands: title, sections: {
    what: '| Work | Do |\n| --- | --- |\n| Mark the bridge | Keep / Later |\n| Print the map | Keep / Later |',
    how: how(current).replace('now', 'Now') } },
  preview: { nature: 'Design', stands: title },
};
assert.equal(long.length, 300);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
const results = [], faults = [];
let browser;

async function commit(request) {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
}

async function setup(topic, sample, actor, agent) {
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail maps', participants: [agent] }] });
  const post = (key, sender, body, extra = {}) => commit({ method: 'agent_message', operation_id: topic + '-' + key,
    topic_id: topic, source: 'topic', sender, body, ...extra });
  const { message_id: root } = await post('root', actor, 'Map tiles for the reopened bridge', {
    divergence_reason: 'An isolated trail map fixture.' });
  const reply = { reply_to: root, reply_without_quote: 'Update the trail map.' };
  const { message_id: answer } = await post('reply', agent, 'I will update the map.', { ...reply, join: true });
  const act = (kind, args) => commit({ method: 'stack_act', kind: 'stack.' + kind,
    operation_id: topic + '-' + kind, sender: agent, message_id: root, args });
  await act('birth', { nature: sample.nature, reply_id: answer, stands: sample.stands,
    done_when: 'Every trail tile shows the reopened bridge and the new detour.' });
  if (sample.sections) await act('cover', { sections: sample.sections });
  if (sample === samples.preview) {
    await act('cover', { payload: { kind: 'preview', text: 'Review the trail map', message_id: answer,
      link: 'https://example.test/map' } });
  }
  if (sample === samples.build || sample === samples.table) {
    const { cover_revision } = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } });
    const ask = sample === samples.table
      ? { text: 'Which tasks should we keep?', options: [], default: null, reason: 'Each task needs a separate answer.' }
      : { text: question, options: ['East trail', 'Creek path'], default: 'East trail', reason: null };
    await post('question', agent, ask.text, { whole_topic: true, post_args: {
      ...reply, intent: 'ask', addressees: [actor], ask_wait: { root_id: root, cover_revision,
        questions: [{ actor_id: actor, ...ask }] },
    } });
  }
  return root;
}

function measure(card) {
  const box = selector => {
    const node = card.querySelector(selector);
    if (!node) return null;
    const style = getComputedStyle(node);
    return { text: node.textContent, width: node.clientWidth, scrollWidth: node.scrollWidth,
      height: node.getBoundingClientRect().height, lines: node.clientHeight / parseFloat(style.lineHeight),
      overflow: style.overflow, ellipsis: style.textOverflow, clamp: style.webkitLineClamp };
  };
  return { status: box('.cover-brief'), step: box('.cover-now-step'), toggle: box('.cover-deep-toggle'),
    overflow: card.scrollWidth - card.clientWidth, words: card.innerText.trim().split(/\s+/).length };
}

async function run(page, origin, root, topic, sample, key, phone, actor, agent) {
  const sheet = page.locator('#messages .reply-stack[data-stack="' + root + '"] > .dossier-cover');
  const ask = sheet.locator('.cover-ask-field');
  const toggle = sheet.getByRole('button', { name: 'Deep dive', exact: true });
  const body = sheet.locator('.cover-deep-body');
  const press = node => phone ? node.tap() : node.click();
  const ready = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    await ask.waitFor();
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
  };
  const tools = sheet.locator('.cover-deep-row > .cover-window-tools');
  const more = tools.getByRole('button', { name: 'More for this cover' });
  const controls = {};
  const shot = async phase => {
    // Capture the complete sheet in a taller viewport at the tested width.
    // Exercise the controls and take measurements at the original height.
    const size = page.viewportSize();
    const height = await sheet.evaluate(node => node.scrollHeight);
    if (height > size.height - 200) await page.setViewportSize({ ...size, height: height + 400 });
    await page.mouse.move(1, 1);
    await sheet.evaluate(async node => {
      node.scrollIntoView({ block: 'center' });
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    if (!before && sample === samples.build && ['closed', 'open'].includes(phase)) {
      if (!phone) await toggle.hover();
      await more.waitFor();
      const pop = tools.getByRole('button', { name: 'Pop out cover' });
      assert.equal(await pop.isVisible(), !phone);
      const placement = await tools.evaluate(node => {
        const rect = node.getBoundingClientRect(), row = node.parentNode.getBoundingClientRect();
        const style = getComputedStyle(node);
        return { height: rect.height, width: rect.width, right: row.right - rect.right,
          center: Math.abs(rect.top + rect.height / 2 - row.top - row.height / 2),
          opacity: style.opacity, pointer: style.pointerEvents };
      });
      assert.ok(placement.center <= 1 && placement.right <= 1 && placement.opacity === '1' && placement.pointer !== 'none',
        JSON.stringify(placement));
      if (phone) assert.ok(placement.width >= 44 && placement.height >= 44);
      controls[phase] = placement;
      if (phase === 'open') assert.deepEqual(controls.open, controls.closed);
    }
    await sheet.screenshot({ path: join(output, key + '-' + phase + '.png'), animations: 'disabled' });
    await page.setViewportSize(size);
  };
  const fold = 'theseus:cover-sections:1:' + JSON.stringify([actor, topic, root]);
  await page.addInitScript(k => {
    const original = Storage.prototype.setItem;
    original.call(localStorage, k, '["preserved"]');
    window.sectionWrites = [];
    for (const method of ['setItem', 'removeItem', 'clear']) {
      const invoke = Storage.prototype[method];
      Storage.prototype[method] = function (...args) {
        if (this === localStorage && (method === 'clear' || args[0].startsWith('theseus:cover-sections:')))
          window.sectionWrites.push([method, args[0]]);
        return invoke.apply(this, args);
      };
    }
  }, fold);
  const fromWait = sample === samples.table || sample === samples.preview;
  await page.goto(origin + '/?topic=' + topic + (fromWait ? '&at=waiting' : ''));
  await ready();
  if (!before && sample === samples.preview) {
    const landing = sheet.locator('.cover-reader-waits .cover-payload.waiting-landing');
    await landing.waitFor();
    assert.ok(await landing.evaluate(n => document.activeElement === n));
  }
  await verifyPencilBuild(page, build);
  assert.equal(await page.locator('html').getAttribute('data-look'), key.split('-')[2]);
  await shot('closed');
  const row = { key, ...await sheet.evaluate(measure) };
  results.push(row);
  console.log(key, row.words, row.overflow);
  if (before) {
    await sheet.locator('details.cover-section:not(.cover-help)').evaluateAll(nodes => {
      for (const node of nodes) node.open = true;
    });
    const more = sheet.locator('.cover-heading > .cover-stands-more:visible');
    if (await more.count()) await press(more);
    await shot('open');
    return;
  }
  const stored = async () => assert.deepEqual(await page.evaluate(k =>
    [localStorage.getItem(k), window.sectionWrites], fold), ['["preserved"]', []]);
  assert.equal(row.overflow, 0);
  assert.equal(row.status.clamp, '2');
  assert.ok(row.status.lines <= 2.05);
  assert.equal(row.toggle.height, phone ? 44 : 28);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await toggle.getAttribute('aria-controls'), await body.getAttribute('id'));
  assert.equal(await body.isVisible(), false);
  assert.equal(await ask.isEnabled(), true);
  if (sample === samples.build) {
    row.controls = controls;
    const menu = page.getByRole('menu', { name: 'This dossier', exact: true });
    for (let visit = 0; visit < 2; visit++) {
      if (phone) await more.tap();
      else if (visit === 0) await more.click();
      else await more.press('Enter');
      await menu.waitFor();
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    }
    assert.equal(row.status.text, title);
    assert.equal(row.step.text, current);
    assert.ok(await sheet.locator('.cover-wait-question').isVisible());
    assert.equal(await sheet.locator('.cover-wait-block-header').count(), 0);
    assert.equal(await sheet.locator('.cover-reader-wait .ask-choice-close').innerText(), 'Close as stale');
    assert.equal(await sheet.locator('.cover-reader-wait .ask-review-trigger').getAttribute('aria-label'), 'Ask if still needed');
    assert.equal(await sheet.locator('.cover-wait-question').evaluate(n => getComputedStyle(n).fontWeight), '650');
    assert.match(await sheet.locator('.ask-choice-chip').first().innerText(), /East trail.*default/);
    await ask.fill('Can you check the new bridge?');
    assert.equal(await sheet.locator('.cover-ask button.cover-answer').isEnabled(), true);
  }
  if (sample === samples.tracking) {
    assert.equal(row.step, null);
    assert.equal(await toggle.getAttribute('data-news'), null);
    await commit({ method: 'stack_act', kind: 'stack.cover', operation_id: topic + '-details',
      sender: agent, message_id: root, args: { sections: { log: 'The ranger counted both entrances again.' } } });
    await sheet.locator('.cover-deep-toggle[data-news]').waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await shot('news');
    row.interactions = 'One dot on a new Log entry, cleared when opened';
  }
  if (sample === samples.status) {
    assert.equal(row.status.text, long);
    if (phone) assert.ok(row.status.lines > 1.9);
  }
  if (sample === samples.step) {
    assert.equal(row.step.text, long);
    assert.equal(row.step.ellipsis, 'ellipsis');
    assert.ok(row.step.lines < 1.05 && row.step.scrollWidth > row.step.width);
  }
  assert.equal(await sheet.evaluate(node => {
    const to = name => node.querySelector(name);
    const ask = to('.cover-ask');
    return ask.nextElementSibling === to('.cover-deep-row') && to('.cover-deep-row').firstElementChild === to('.cover-deep-toggle') &&
      ask.previousElementSibling === (to('.cover-reader-waits') || to('.cover-now') || to('.cover-heading'));
  }), true);
  if (sample === samples.preview) {
    const preview = sheet.locator('.cover-reader-waits .cover-payload');
    await preview.locator('.cover-accept').waitFor();
    assert.equal(await body.locator('.cover-payload').count(), 0);
    assert.ok(await preview.evaluate(n => getComputedStyle(n).gridTemplateColumns.split(' ').length === 1 &&
      getComputedStyle(n).getPropertyValue('--cover-wait-tag-ink').trim() !== ''));
    assert.equal(await preview.locator('.cover-accept').isEnabled(), true);
    assert.equal(await page.evaluate(() => localStorage.getItem(document.querySelector('.cover-deep-toggle').dataset.coverDiveScope)), null);
    row.interactions = 'Preview wait above Ask, one column, active Accept, no saved disclosure';
  }
  if (sample === samples.table) {
    assert.equal(row.step.text, current);
    const cue = sheet.getByRole('button', { name: 'Choose in What ›' });
    if (phone) await press(cue);
    else await cue.press('Enter');
    const first = body.locator('.cover-row-choice').first();
    await first.waitFor();
    assert.equal(await first.evaluate(n => document.activeElement === n), true);
    assert.ok(await first.evaluate(n => n.getBoundingClientRect().top >= 0 && n.getBoundingClientRect().bottom <= innerHeight));
    assert.equal(await toggle.evaluate(n => localStorage.getItem(n.dataset.coverDiveScope)), null);
    row.interactions = 'Choose in What temporarily opens, scrolls and focuses Keep';
  } else if (phone) await press(toggle);
  else await toggle.press('Enter');
  await body.waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await toggle.getAttribute('data-news'), null);
  assert.equal(await body.evaluate(n => getComputedStyle(n).borderTopWidth), '0px');
  assert.equal(await body.locator('.cover-stands').textContent(), sample.stands);
  assert.equal(await body.locator('.cover-section-count').count(), 0);
  assert.equal(await body.locator('details.cover-structured-section').count(),
    await body.locator('.cover-field').count());
  assert.ok(await body.locator('.cover-keeper').isVisible());
  assert.equal(await sheet.evaluate(n => n.scrollWidth - n.clientWidth), 0);
  if (sample === samples.build) {
    assert.equal(await ask.inputValue(), 'Can you check the new bridge?');
    await ask.fill('');
    await ask.blur();
  }
  await shot('open');
  await stored();
  if (sample === samples.fix) {
    const links = body.locator('.cover-link-row');
    const quiet = async () => {
      assert.equal(await toggle.getAttribute('data-news'), null);
      assert.equal(await toggle.getAttribute('aria-description'), null);
    };
    await press(toggle);
    await page.waitForLoadState('networkidle');
    await quiet();
    assert.equal(await links.count(), 0);
    for (const [i, name] of ['first', 'next'].entries()) {
      const reads = [];
      const observe = response => {
        if (response.url().endsWith('/api/view') && response.request().postDataJSON()?.name === 'topic_links')
          reads.push(response.status());
      };
      if (flags.includes('--retry-links')) {
        page.on('response', observe);
        await control({ method: 'read_fault', name: 'topic_links', status: 503,
          body: { error: { code: 'CAPABILITIES_UNAVAILABLE', message: 'Temporary link read failure.' } } });
      }
      await commit({ method: 'agent_message', operation_id: topic + '-link-' + name,
        topic_id: topic, source: 'topic', sender: agent, reply_to: root,
        reply_without_quote: 'Share a map for the route.',
        body: '[Trail ' + name + '](https://example.test/preview/' + name + ')' });
      await links.nth(i).waitFor({ state: 'attached' });
      if (flags.includes('--retry-links')) {
        page.off('response', observe);
        assert.deepEqual(reads.slice(0, 2), [503, 200]);
        console.log(key, name, 'link read', reads);
      }
      await sheet.locator('.cover-deep-toggle[data-news]').waitFor();
      assert.equal(await toggle.getAttribute('aria-description'), 'Details updated');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      await shot('link-' + name);
      await press(toggle);
      await quiet();
      await links.nth(i).waitFor();
      assert.equal(await links.first().locator('.cover-delivery-title').textContent(), 'Trail ' + name);
      if (i === 0) {
        // A populated initial snapshot is quiet too, even though the rows are new to this mount.
        await press(toggle);
        await page.waitForLoadState('networkidle');
        await page.reload();
        await ready();
        await links.first().waitFor({ state: 'attached' });
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        await quiet();
      }
    }
    await shot('link-open');
    row.links = 'Quiet initial snapshots, first and next links signal, opening clears both';
  }
  if (sample === samples.table) {
    await body.locator('.cover-row-choice').first().press('Space');
    assert.equal(await body.locator('.cover-row-choice-send').isEnabled(), true);
  }
  if (sample !== samples.build && sample !== samples.table) return;
  // Let outstanding same-origin reads and draft writes finish before leaving.
  await page.waitForLoadState('networkidle');
  await page.reload();
  await ready();
  if (sample === samples.table) {
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await stored();
    return;
  }
  await body.waitFor();
  await toggle.press('Space');
  assert.equal(await body.isVisible(), false);
  await stored();
  await page.waitForLoadState('networkidle');
  await page.reload();
  await ready();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await stored();
  const reply = sheet.getByRole('button', { name: 'Reply…', exact: true });
  await press(reply);
  const reader = page.locator('#reader[open]');
  await reader.locator('#writing-body').waitFor();
  assert.match(await reader.locator('#writing-to').textContent(), /Answering/);
  await page.keyboard.press('Escape');
  await reader.waitFor({ state: 'hidden' });
  const choice = sheet.locator('button.ask-choice-chip[data-option="East trail"]');
  await choice.focus();
  await choice.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.option), 'Creek path');
  await page.keyboard.press('Enter');
  await sheet.locator('.cover-wait-receipt').filter({ hasText: 'Creek path' }).waitFor();
  await stored();
  const text = 'Can you check the new bridge?';
  await ask.fill(text);
  await press(sheet.getByRole('button', { name: 'Ask', exact: true }));
  for (let i = 0; i < 60 && await ask.inputValue(); ++i) await page.waitForTimeout(100);
  assert.equal(await ask.inputValue(), '');
  let sent = [];
  for (let i = 0; i < 60 && !sent.length; ++i) {
    const record = await control({ method: 'agent_view', actor, name: 'topic_messages',
      args: { topic_id: topic, limit: 20, direction: 'before' } });
    sent = record.items.filter(item => item.body?.includes(text));
    if (!sent.length) await page.waitForTimeout(100);
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].reply_to, root);
  const source = await control({ method: 'agent_view', actor, name: 'source',
    args: { source_ref: { kind: 'message', id: sent[0].id } } });
  assert.equal(source.intent, 'ask');
  assert.equal(source.quotes[0].source.part, 'stands');
  assert.equal(source.quotes[0].source.id, root);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await stored();
  row.interactions = 'Ask sent with cover quote, reload open and closed, Reply, arrow navigation, answer, receipt';
}

try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 1000 },
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light' });
    try {
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      for (const [name, sample] of Object.entries(samples)) {
        const key = [engine, width, look, name].join('-');
        if (flags.includes('--retry-links') && sample !== samples.fix) continue;
        if (flags.includes('--quick') && (width !== 390 || look !== 'black')) continue;
        const topic = 'trail-' + key, root = await setup(topic, sample, actor, agent);
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => faults.push({ key, message: error.message, stack: error.stack }));
        try {
          await run(page, origin, root, topic, sample, key, phone, actor, agent);
          // Avoid closing a WebKit page while the interaction is still loading its views.
          await page.waitForLoadState('networkidle');
        } catch (error) {
          await page.screenshot({ path: join(output, key + '-failure.png') });
          throw error;
        } finally { await page.close(); }
      }
    } finally { await context.close(); }
  }
  assert.deepEqual(faults, []);
} finally {
  await browser?.close();
  child.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(output, engine + '.json'), JSON.stringify(results, null, 2) + '\n');
}

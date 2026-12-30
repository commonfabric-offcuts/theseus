import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [];
let browser;
let serial = 0;
async function commit(request) {
  const result = await control({ operation_id: '1368-' + ++serial, ...request });
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return result.result;
}

function badgeGeometry(row) {
  const wait = row.querySelector('.topic-state.mine');
  const unread = row.querySelector('.unread-count');
  const box = wait?.getBoundingClientRect();
  const words = document.createRange();
  if (wait) words.selectNodeContents(wait);
  const icon = wait && getComputedStyle(wait, '::before');
  return {
    wait: wait?.textContent,
    unread: unread?.textContent,
    label: wait?.getAttribute('aria-label'),
    edge: (box ?? unread.getBoundingClientRect()).right,
    gap: wait && unread ? box.left - unread.getBoundingClientRect().right : null,
    inOrder: wait && icon ? words.getBoundingClientRect().right < box.right - parseFloat(icon.width) : null,
    icon: icon && [icon.content, icon.width, icon.height, icon.borderRadius, icon.backgroundColor, icon.color],
    unreadFill: unread && getComputedStyle(unread).backgroundColor,
  };
}

try {
  const { instance_id: instance, actor, agent, origin } = await control({ method: 'ready' });
  const topics = ['sibling', 'filed-unread', 'filed-question', 'filed-mixed', 'filed-nested'];
  for (const receipt of await control({ method: 'navigation_topics',
    topics: topics.map(id => ({ id: 'badge-' + id, title: 'Badge ' + id })) })) {
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  const folders = [];
  for (const [name, type, waiting, unread] of [
    ['Filed updates', 'unread', undefined, '1'],
    ['Waiting on you', 'question', '1', undefined],
    ['Planning and drafts', 'mixed', '2', '3'],
  ]) {
    const { folder } = await commit({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
      args: { name, topic_ids: ['badge-filed-' + type] } });
    folders.push({ id: folder.id, name, type, waiting, unread });
  }
  const { folder: nested } = await commit({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
    args: { name: 'Nested drafts', parent_id: folders[2].id, topic_ids: ['badge-filed-nested'] } });
  async function post(type, ask, read = false) {
    const answers = { root_id: null, cover_revision: 0, questions: [
      { actor_id: actor, text: 'Which page?', options: ['First', 'Second'], default: 'First', reason: null },
    ] };
    await commit({ method: 'agent_message', topic_id: 'badge-' + type, whole_topic: true, join: true,
      sender: agent, read, body: ask ? 'Which page?' : 'An unread update.',
      post_args: { divergence_reason: 'New fixture message.',
        ...(ask ? { addressees: [actor], intent: 'ask', ask_wait: answers } : {}) } });
  }
  await post('sibling', true);
  await post('filed-unread', false);
  await post('filed-question', true, true);
  await post('filed-mixed', true);
  await post('filed-mixed', true);
  await post('filed-nested', false);

  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['black', 'paper']) for (const width of [1280, 390]) {
    const phone = width === 390;
    const label = look + '-' + width;
    const result = { label, badges: [] };
    cases.push(result);
    const context = await browser.newContext({ viewport: { width, height: 880 }, isMobile: phone,
      hasTouch: phone, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    try {
      await context.addInitScript(({ instance, actor, look }) => {
        localStorage.setItem('theseus-look', look);
        localStorage.setItem('theseus-highlight', '2');
        localStorage.setItem('theseus-rail-spacing', 'compact');
        sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), '{"w1":true}');
      }, { instance, actor, look });
      const page = await context.newPage();
      page.setDefaultTimeout(6500);
      await page.goto(origin + '/?topic=t1');
      await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
      if (phone) await page.locator('#rail-open').tap();
      const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
      const topic = outcome.locator('a[data-topic-id="badge-sibling"]');
      if (!await topic.isVisible()) await outcome.locator('.ol-disclosure').first().click();
      await topic.locator('.topic-state.mine').waitFor();
      const sibling = await topic.evaluate(badgeGeometry);
      for (const folder of folders) {
        const box = outcome.locator(`.ol-folder[data-folder-id="${folder.id}"]`);
        const row = box.locator(':scope > .ol-folder-name[aria-expanded=false]');
        await row.locator(folder.waiting ? '.topic-state.mine' : '.unread-count').waitFor();
        result.badges.push(await row.evaluate(badgeGeometry));
      }
      await page.locator('#rail').screenshot({ path: join(output, label + '-closed.png') });
      for (const [index, badge] of result.badges.entries()) {
        const folder = folders[index];
        assert.ok(Math.abs(badge.edge - sibling.edge) <= 0.5, `${folder.name} right edge: ${badge.edge} vs ${sibling.edge}`);
        assert.equal(badge.wait, folder.waiting);
        assert.equal(badge.unread, folder.unread);
        if (folder.waiting) {
          assert.deepEqual(badge.icon, sibling.icon);
          assert.equal(badge.inOrder, true);
          assert.match(badge.label, new RegExp('^' + folder.waiting + ' questions?$'));
        }
        if (badge.gap !== null) {
          assert.ok(Math.abs(badge.gap - sibling.gap) <= 0.5, `${folder.name} badge gap: ${badge.gap} vs ${sibling.gap}`);
          assert.equal(badge.unreadFill, sibling.unreadFill);
        }
      }
      const mixed = folders[2];
      const box = outcome.locator(`.ol-folder[data-folder-id="${mixed.id}"]`);
      const row = box.locator(':scope > .ol-folder-name');
      const marks = row.locator('.ol-folder-marks');
      const pencil = box.locator('.ol-new-topic').first();
      assert.equal(await marks.evaluate(node => getComputedStyle(node).opacity), '1');
      if (!phone) {
        const primary = await page.evaluate(() => /Mac/.test(navigator.platform) ? 'Meta' : 'Control');
        await row.hover();
        assert.equal(await pencil.evaluate(node => getComputedStyle(node).pointerEvents), 'auto');
        assert.equal(await marks.evaluate(node => getComputedStyle(node).opacity), '0');
        assert.deepEqual(await row.evaluate(badgeGeometry), result.badges[2]);
        await page.locator('#rail').screenshot({ path: join(output, label + '-hover.png') });
        await pencil.hover();
        const fill = () => box.evaluate(node => [
          getComputedStyle(node.querySelector('.ol-folder-name')).backgroundColor,
          getComputedStyle(node.querySelector('.ol-folder-create-buttons')).backgroundColor,
        ]);
        const hoverFill = await fill();
        assert.equal(hoverFill[1], hoverFill[0]);
        await row.click({ modifiers: [primary] });
        const selectedFill = await fill();
        assert.equal(selectedFill[1], selectedFill[0]);
        await row.click({ modifiers: [primary] });
      } else {
        assert.equal(await pencil.evaluate(node => getComputedStyle(node).pointerEvents), 'none');
      }
      await page.mouse.move(0, 0);
      await page.keyboard.press('Tab');
      await row.focus();
      assert.equal(await row.evaluate(node => node.matches(':focus-visible')), true);
      assert.equal(await marks.evaluate(node => getComputedStyle(node).opacity), '0');
      assert.deepEqual(await row.evaluate(badgeGeometry), result.badges[2]);
      if (phone) await row.tap();
      else await row.click();
      await box.locator(':scope > .ol-folder-name[aria-expanded=true]').waitFor();
      await box.locator('a[data-topic-id="badge-filed-mixed"]').waitFor();
      assert.equal(await marks.locator('.topic-state,.unread-count').count(), 0);
      const nestedMarks = box.locator(`.ol-folder[data-folder-id="${nested.id}"] .ol-folder-marks`);
      await nestedMarks.locator('.unread-count').waitFor();
      if (!phone) await row.hover();
      assert.equal(await nestedMarks.evaluate(node => getComputedStyle(node).opacity), '1');
      await page.locator('#rail').screenshot({ path: join(output, label + '-open.png') });
    } catch (error) {
      result.error = error.stack;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const stopped = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ engine, cases, stopped, errors: errors() }, null, 2));
  assert.equal(stopped.code, 0);
  assert.equal(errors(), '');
}
assert.deepEqual(cases.filter(test => test.error), []);

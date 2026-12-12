import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, only] = process.argv.slice(2);
assert.ok(output, 'Supply an evidence directory');
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
const longActor = 'smarter-agent';
const longName = 'Alexandria ' + 'International Workshop '.repeat(15).trim();

const row = async (composer, { touch, design, card = false }) => {
  const geometry = await composer.evaluate(node => {
    const box = element => {
      if (!element || element.hidden) return null;
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, width, height, center: (top + bottom) / 2 };
    };
    const to = node.querySelector('.to-note'), words = to.querySelector('.to-note-words');
    const chip = node.querySelector('.who-chip');
    const design = node.querySelector('.design-picker-toggle'), send = node.querySelector('.compose-send');
    return {
      chip: box(chip), to: box(to), status: box(node.querySelector('.save-status')),
      design: box(design), send: box(send), plus: box(node.querySelector('.plus-button')),
      root: box(node), chipText: chip.textContent, chipOverflow: chip.scrollWidth > chip.clientWidth,
      toVisible: !to.hidden && (words ? getComputedStyle(words).position !== 'absolute' : true),
      designAdjacent: design.nextElementSibling === send,
      overflow: node.scrollWidth - node.clientWidth,
    };
  });
  assert.ok(geometry.chip.width > 0 && geometry.status.width > 0, JSON.stringify(geometry));
  for (const key of ['chip', 'status', ...(design ? ['design'] : [])]) {
    assert.ok(Math.abs(geometry[key].center - geometry.send.center) <= 1, `${key} and Send: ${JSON.stringify(geometry)}`);
  }
  assert.ok(geometry.chip.right <= geometry.status.left + 1, 'the recipient precedes the status');
  assert.ok(geometry.send.right <= geometry.root.right && geometry.overflow <= 1, JSON.stringify(geometry));
  if (touch) assert.ok(geometry.send.height >= 44, 'Send keeps a 44px touch target');
  if (design) {
    assert.ok(geometry.designAdjacent, 'Design precedes Send in keyboard order');
    assert.ok(geometry.status.right <= geometry.design.left + 1, 'the status precedes Design');
    assert.ok(Math.abs(geometry.design.height - geometry.send.height) <= .5, 'actions match heights');
    assert.ok(Math.abs(geometry.design.height - geometry.design.width) <= .5, 'Design is square in the feed');
    assert.ok(geometry.send.left - geometry.design.right >= 7.5 && geometry.send.left - geometry.design.right <= 8.5, 'actions keep their half-rem gap');
  } else if (card) {
    assert.equal(geometry.design, null, 'replies have no Design control');
  }
  assert.ok(geometry.plus.top > geometry.send.top, 'the attachment control is on the writing row');
  return geometry;
};

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'actor_name', actor_id: longActor, name: longName });
  await control({ method: 'actor_name', actor_id: agent, name: 'Lin' });
  for (const [engine, browserType] of [['chromium', chromium], ['webkit', webkit]]) {
    if (only && !only.startsWith(engine)) continue;
    const browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME_FOR_TESTING } : {});
    try {
      for (const width of [320, 375, 390, 1280]) {
        const variant = `${engine}-${width}`, touch = width <= 390;
        if (only && only !== engine && only !== variant) continue;
        const topic = `978-${variant}`;
        const [made] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Planning the workshop', participants: [longActor, agent] }] });
        assert.equal(made.status, 'committed', JSON.stringify(made.error));
        const opening = await control({ method: 'agent_message', operation_id: topic + '-opening', source: 'topic', topic_id: topic,
          sender: longActor, addressees: [actor], join: true, body: 'Can you bring the schedule?', divergence_reason: 'Open a separate workshop question.' });
        assert.equal(opening.status, 'committed', JSON.stringify(opening.error));
        const context = await browser.newContext({ viewport: { width, height: 950 }, isMobile: touch, hasTouch: touch,
          reducedMotion: 'reduce' });
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(9000);
          const faults = [];
          page.on('pageerror', error => faults.push(error.message));
          await page.goto(origin + '/?topic=' + topic);
          await page.locator('body[data-ready=true]').waitFor();
          const composer = page.locator('#inline-composer'), writing = composer.locator('#inline-writing-body');
          const design = composer.locator('#inline-design'), chip = composer.locator('#inline-who-chip');
          const send = composer.locator('#inline-send');
          const press = locator => touch ? locator.tap() : locator.click();
          const saved = () => composer.locator('#inline-save-state[data-save=saved]').waitFor({ state: 'attached' });
          await writing.fill('The workshop runs on Thursday.');
          await saved();
          assert.equal(await design.getAttribute('aria-pressed'), 'false');
          const ordinary = await row(composer, { touch, design: true });
          if (width === 320) assert.equal(ordinary.toVisible, false, 'hide To when only a few characters fit');
          if (width === 1280) assert.equal(ordinary.toVisible, true, 'To remains visible with room');
          await composer.screenshot({ path: join(output, variant + '-off.png') });
          const tab = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
          const checkKeyboard = async () => {
            await chip.focus();
            await page.keyboard.press(tab);
            assert.equal(await design.evaluate(node => node === document.activeElement), true);
            await page.keyboard.press(tab);
            assert.equal(await send.evaluate(node => node === document.activeElement), true);
          };
          await checkKeyboard();

          await writing.fill(`@${longActor} The workshop runs on Thursday.`);
          await page.waitForFunction(() => document.querySelector('#inline-who-chip').textContent.includes('Alexandria'));
          const named = await row(composer, { touch, design: true });
          if (touch) {
            assert.equal(named.toVisible, false, 'the long recipient claims room before the To line');
            assert.ok(named.chipOverflow, 'the chip ellipsizes its long recipient');
          }
          await press(design);
          await composer.locator('#inline-design-mobile .designed-card').waitFor();
          assert.equal(await design.getAttribute('aria-pressed'), 'true');
          const on = await row(composer, { touch, design: true });
          assert.equal(on.send.left, named.send.left, 'Design on leaves Send in place');
          const preview = await composer.locator('#inline-design-mobile').boundingBox();
          const field = await writing.boundingBox();
          assert.ok(preview.y >= field.y + field.height - 1, 'the preview stays below the writing');
          await composer.screenshot({ path: join(output, variant + '-long-on.png') });
          await writing.fill(`@${longActor} ${'The workshop runs on Thursday.\n'.repeat(12)}`);
          await composer.and(page.locator('[data-full-field]')).waitFor();
          await checkKeyboard();
          if (touch) {
            const taller = await composer.locator('#inline-taller-field').boundingBox();
            const expandedField = await writing.boundingBox();
            assert.ok(taller.x >= expandedField.x + expandedField.width, 'Taller has room beside the writing');
          }
          await press(design);

          await writing.fill(`@${agent} The schedule is ready.`);
          await page.waitForFunction(() => document.querySelector('#inline-who-chip').textContent.includes('Lin'));
          await press(chip);
          await press(composer.locator('#inline-intent-row [data-intent=whisper]'));
          const done = composer.locator('#inline-who-done');
          if (await done.isVisible()) await press(done);
          await design.waitFor({ state: 'hidden' });
          const whispered = await row(composer, { touch });
          assert.match(whispered.chipText, /Whisper to Lin.*only you two/);
          await composer.screenshot({ path: join(output, variant + '-whisper.png') });

          await writing.fill('');
          const card = page.locator(`#messages .message-card[data-id="${opening.result.message_id}"]`);
          await card.waitFor();
          await card.scrollIntoViewIfNeeded();
          await card.focus();
          if (!touch) await card.locator('.message-preview').hover();
          const replyButton = card.locator(':scope > .message-reactions .message-card-reply');
          await press(replyButton);
          const reply = card.locator('.card-reply-composer');
          await reply.getByRole('textbox', { name: 'Reply', exact: true }).fill('I will bring it.');
          await reply.locator('[data-save=saved]').waitFor({ state: 'attached' });
          const replyRow = await row(reply, { touch, card: true });
          assert.match(replyRow.chipText, /Alexandria/);
          if (touch) assert.ok(replyRow.chip.width >= 96, `the reply chip has room for a long name: ${replyRow.chip.width}px`);
          await reply.screenshot({ path: join(output, variant + '-card-reply.png') });
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'the page has no horizontal scroll');
          assert.deepEqual(faults, []);
          console.log('PASS', variant, 'feed, Design off and on, long name, Whisper, card reply');
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}

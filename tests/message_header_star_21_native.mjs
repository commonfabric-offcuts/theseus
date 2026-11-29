import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [evidence, phase] = process.argv.slice(2);
const baseline = phase === 'before';
const timezoneId = new Date().getUTCHours() < 12 ? 'Etc/GMT+12' : 'UTC';
await mkdir(evidence, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const observations = [];
let browser;

const name = 'Field Research and Editorial Coordination Assistant for the Coastal Survey';
const messages = {
  time: 'Field notes for the inland route.',
  edited: 'The trail meets the creek at the lower crossing.',
  changes: 'The trail handbook is ready for its third review.',
};

function measure(line, kind) {
  const star = line.querySelector('.card-star');
  const label = line.querySelector({ time: 'time', edited: '.message-edited', changes: '.message-changes-toggle' }[kind]);
  const range = new Range();
  range.selectNodeContents(label);
  const last = kind === 'changes' ? label.getBoundingClientRect() : Array.from(range.getClientRects()).at(-1);
  const name = line.querySelector('.author-name');
  range.selectNodeContents(name);
  const nameLines = Array.from(range.getClientRects()).filter(rect => rect.width > 0).length;
  range.selectNodeContents(star);
  const glyph = range.getBoundingClientRect();
  const slot = star.getBoundingClientRect();
  const lineBox = line.getBoundingClientRect();
  const timestamp = line.querySelector('.message-time');
  const edit = line.querySelector('.message-header-tail > .message-edited');
  const overlap = Math.min(last.right, glyph.right) - Math.max(last.left, glyph.left);
  return {
    label: label.textContent, name: name.textContent, nameLines,
    editPrefix: edit?.textContent.slice(0, 2),
    timeSuffix: timestamp.textContent.trimEnd().slice(-1),
    editBelowTime: edit ? edit.getBoundingClientRect().top > timestamp.getBoundingClientRect().top + 1 : false,
    sameLine: glyph.top < last.bottom && glyph.bottom > last.top,
    overlap, gap: slot.left - last.right, left: slot.left - lineBox.left, top: slot.top - lineBox.top, width: slot.width, height: slot.height,
    font: parseFloat(getComputedStyle(star).fontSize), visibility: getComputedStyle(star).visibility,
    hitWidth: parseFloat(getComputedStyle(star, '::after').width) || slot.width,
    inline: { padding: getComputedStyle(label.closest('.message-time,.message-edited')).paddingRight, margin: getComputedStyle(star).marginInlineStart },
  };
}

async function seed(origin, agent, actor) {
  const ids = {};
  await control({ method: 'actor_name', actor_id: agent, name });
  const post = async (kind, body) => {
    const result = await control({ method: 'agent_message', operation_id: 'star21-' + kind, sender: agent,
      body, whole_topic: true, post_args: { addressees: [actor], intent: 'tell', divergence_reason: 'Independent fixture header' } });
    assert.equal(result.status, 'committed');
    ids[kind] = result.result.message_id;
  };
  const edit = async kind => {
    const result = await control({ method: 'agent_edit', operation_id: 'star21-edit-' + kind, sender: agent,
      message_id: ids[kind], body: messages[kind] });
    assert.equal(result.status, 'committed');
  };
  await post('time', messages.time);
  await post('changes', 'The trail handbook is ready for its second review.');
  const page = await browser.newPage();
  try {
    await page.goto(origin + '/?topic=t1&message=' + ids.changes);
    await page.locator('#reader[open] #source-body', { hasText: 'second review' }).waitFor();
  } finally { await page.close(); }
  await post('edited', 'The trail meets the creek at the upper crossing.');
  await edit('edited');
  await edit('changes');
  return ids;
}

try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  const chromeOptions = { headless: true, executablePath: process.env.AIM_CHROME };
  browser = await playwright.chromium.launch(chromeOptions);
  const ids = await seed(origin, agent, actor);
  for (const engine of ['chromium', 'webkit']) {
    if (engine === 'webkit') {
      await browser.close();
      browser = await playwright.webkit.launch({ headless: true });
    }
    for (const [width, colorScheme] of [[390, 'light'], [390, 'dark'], [1280, 'light']]) {
      const phone = width === 390;
      if (observations.length) {
        for (const [kind, id] of Object.entries(ids)) {
          const reset = await control({ method: 'stack_act', sender: actor, kind: 'message.star', message_id: id,
            operation_id: `star21-reset-${engine}-${width}-${colorScheme}-${kind}`, args: { starred: false } });
          assert.equal(reset.status, 'committed');
        }
      }
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone, colorScheme,
        timezoneId });
      const faults = [];
      page.setDefaultTimeout(6000);
      page.on('pageerror', error => faults.push(error.message));
      try {
        await page.goto(origin + '/?topic=t1');
        await page.locator('#messages .message-card .message-changes-toggle').first().waitFor();
        const kinds = {};
        const starred = (kind, on) => page.waitForFunction(({ id, state }) =>
          document.querySelector('#messages .message-card[data-id="' + id + '"] .card-star')?.getAttribute('aria-pressed') === state,
        { id: ids[kind], state: String(on) });
        for (const kind of Object.keys(messages)) {
          const card = page.locator('#messages .message-card[data-id="' + ids[kind] + '"]');
          const line = card.locator('.message-author');
          const star = line.locator('.card-star');
          await line.waitFor();
          if (kind === 'edited') assert.equal(await line.locator('.message-changes-toggle').count(), 0);
          await starred(kind, false);
          await page.mouse.move(2, 2);
          const resting = await line.evaluate(measure, kind);
          if (phone) await card.focus();
          else await card.hover();
          const lit = await line.evaluate(measure, kind);
          assert.equal(resting.visibility, 'hidden');
          assert.equal(lit.visibility, 'visible');
          assert.equal(lit.left, resting.left, 'lighting keeps the same slot');
          assert.equal(lit.top, resting.top, 'lighting keeps the same line');
          if (!baseline) {
            assert.equal(lit.name, name);
            if (kind === 'time') assert.match(lit.label, / PM\b/);
            else {
              assert.equal(lit.editPrefix, '·\u00a0', 'the separator travels with Edited');
              assert.notEqual(lit.timeSuffix, '·', 'the timestamp has no trailing separator');
            }
            if (phone && kind === 'edited') assert.equal(lit.editBelowTime, true, 'Edited wraps to the next line');
            assert.equal(lit.sameLine, true, kind + ' and star stay together');
            assert.ok(lit.gap >= lit.font * 0.3 - 0.25, JSON.stringify(lit));
            assert.ok(lit.overlap < 0, JSON.stringify(lit));
            assert.ok(Math.abs(lit.width - (kind === 'changes' ? (phone ? 44 : 24) : lit.font)) < 0.25, JSON.stringify(lit));
            if (phone) assert.ok(lit.hitWidth >= 44, JSON.stringify(lit));
          }
          if (!baseline && !phone && kind === 'time') {
            await card.focus();
            await page.keyboard.press('Tab');
            assert.equal(await star.evaluate(node => node === document.activeElement), true);
            await page.keyboard.press('Space');
          } else if (phone) await star.tap();
          else await star.click();
          await starred(kind, true);
          kinds[kind] = { resting, lit };
          if (phone) {
            await page.locator('#topic-title').tap();
            await page.evaluate(() => document.activeElement.blur());
            await card.scrollIntoViewIfNeeded();
            await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
            await card.screenshot({ path: join(evidence, engine + '-' + colorScheme + '-' + kind + '.png'), animations: 'disabled' });
          }
        }
        assert.deepEqual(faults, []);
        observations.push({ engine, width, colorScheme, kinds });
      } finally { await page.close(); }
    }
  }
  if (!baseline) assert.ok(observations.filter(row => row.width === 390).every(row =>
    Object.values(row.kinds).every(state => state.lit.nameLines > 1)), 'the long author wraps in all four previews');
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(evidence, 'observations.json'), JSON.stringify({ observations, fixtureExit, errors: errors(), browserClosed: !browser?.isConnected() }, null, 2));
  assert.equal(fixtureExit.code, 0);
}

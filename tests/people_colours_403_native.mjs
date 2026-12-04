import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const { AIM_PLAYWRIGHT_CORE, AIM_CHROME_FOR_TESTING, AIM_PEOPLE_PREVIEWS } = process.env;
const { chromium } = await import(pathToFileURL(resolve(AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--other-person', '--agent-colors', '--freshness'], {
  env: { ...process.env, PYTHONPATH: process.cwd(), THESEUS_DELEGATED_ACTS: '1' }, stdio: ['pipe', 'pipe', 'inherit'],
});
const closed = once(fixture, 'exit');
const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
let serial = 0;
async function control(method, args = {}) {
  const id = ++serial;
  fixture.stdin.write(JSON.stringify({ method, id, ...args }) + '\n');
  const line = await lines.next();
  if (line.done) throw Error('The colour fixture stopped.');
  const result = JSON.parse(line.value);
  assert.equal(result.id, id);
  assert.equal(result.failure, undefined);
  return result.answer;
}

let browser;
try {
  const [{ origin, actor }, { own, direct, delegated }] = [await control('ready'), await control('people_colours_403')];
  browser = await chromium.launch({ executablePath: AIM_CHROME_FOR_TESTING });
  const laptop = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', hasTouch: true, isMobile: true });
  const personId = 'fixture-other-person';
  const card = (page, id) => page.locator(`.message-card[data-id="${id}"]`);
  const named = page => page.locator('#participants .pill-name').filter({ hasText: personId });
  const ready = page => page.locator('body[data-ready=true]').waitFor();
  const shot = (page, file) => AIM_PEOPLE_PREVIEWS ? page.screenshot({ path: resolve(AIM_PEOPLE_PREVIEWS, file + '.png') }) : undefined;
  async function attributionTint(page) {
    const colors = await card(page, delegated).evaluate(element => {
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(--agent-tag)';
      element.append(probe);
      const wanted = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return {
        principal: getComputedStyle(element.querySelector('.delegated-for')).backgroundColor,
        writer: getComputedStyle(element.querySelector('.author-name')).backgroundColor,
        wanted,
      };
    });
    assert.equal(colors.writer, 'rgba(0, 0, 0, 0)', 'the writer’s name stays plain');
    assert.notEqual(colors.wanted, 'rgba(0, 0, 0, 0)');
    assert.equal(colors.principal, colors.wanted, 'the author’s palette tint is on the principal label');
  }
  for (const page of [laptop, phone]) page.setDefaultTimeout(7000);
  await laptop.goto(origin + '/?topic=t1');
  await ready(laptop);
  await card(laptop, direct).waitFor();
  assert.doesNotMatch(await card(laptop, direct).getAttribute('class'), /agent-|person-card/);
  assert.doesNotMatch(await card(laptop, delegated).getAttribute('class'), /agent-|person-card/);
  await named(laptop).click();
  const picker = laptop.getByRole('dialog', { name: /^Color for / });
  await picker.getByRole('button', { name: 'No color' }).waitFor();
  await picker.getByRole('button', { name: /^Rose/i }).click();
  await card(laptop, direct).and(laptop.locator('.person-card.agent-rose')).waitFor();
  await card(laptop, delegated).and(laptop.locator('.person-card.agent-rose')).waitFor();
  assert.match(await card(laptop, delegated).locator('.message-author').textContent(), /fable.*for fixture-other-person/i);
  assert.match(await card(laptop, own).getAttribute('class'), /own-message/);
  assert.doesNotMatch(await card(laptop, own).getAttribute('class'), /agent-rose/);
  assert.equal(await named(laptop).evaluate(node => node === document.activeElement), true);
  const principal = card(laptop, delegated).getByRole('button', { name: /Change fixture-other-person/ });
  await principal.waitFor();
  await principal.click();
  await picker.getByRole('button', { name: 'No color' }).waitFor();
  assert.match(await picker.getAttribute('aria-label'), /fixture-other-person/);
  await laptop.keyboard.press('Escape');
  await principal.focus();
  await laptop.keyboard.press('Enter');
  await picker.getByRole('button', { name: 'No color' }).waitFor();
  await laptop.keyboard.press('Escape');
  assert.equal(await principal.evaluate(node => node === document.activeElement), true);
  await attributionTint(laptop);
  await shot(laptop, 'people-colours-1280-light-topic');

  await phone.goto(origin + '/?topic=t1');
  await ready(phone);
  await card(phone, direct).and(phone.locator('.person-card.agent-rose')).waitFor();
  await named(phone).tap();
  await phone.getByRole('dialog', { name: /^Color for / }).waitFor();
  await shot(phone, 'people-colours-390-dark-picker');
  await phone.getByRole('button', { name: 'No color', exact: true }).tap();
  await card(phone, direct).and(phone.locator('.message-card:not(.person-card)')).waitFor();
  await named(phone).tap();
  await phone.getByRole('button', { name: /^Rose/i }).tap();
  await card(phone, delegated).and(phone.locator('.person-card.agent-rose')).waitFor();
  await attributionTint(phone);
  await shot(phone, 'people-colours-390-dark-topic');

  await laptop.goto(origin + `/?topic=t1&message=${delegated}`);
  await laptop.locator('.reading-pane.person-pane.agent-rose').waitFor();
  await laptop.goto(origin + '/?workspace=w1');
  await ready(laptop);
  const preview = laptop.locator('[data-topic-id=t1] .outcome-topic-latest.agent-rose');
  await preview.waitFor();
  const previewByline = preview.locator('.who');
  assert.match(await previewByline.textContent(), /fable.*for fixture-other-person/i);
  const previewColors = await previewByline.evaluate(byline => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--ink)';
    probe.style.backgroundColor = 'var(--agent-tag)';
    byline.append(probe);
    const expected = getComputedStyle(probe);
    const colors = {
      writer: getComputedStyle(byline).color, ink: expected.color,
      author: getComputedStyle(byline.querySelector('.delegated-for')).backgroundColor, tint: expected.backgroundColor,
    };
    probe.remove();
    return colors;
  });
  assert.equal(previewColors.writer, previewColors.ink);
  assert.equal(previewColors.author, previewColors.tint);
  await laptop.locator(`.outcome-agent[data-actor-id="${personId}"].agent-rose`).waitFor();
  await shot(laptop, 'people-colours-1280-light-outcome');
  await laptop.goto(origin + '/?team=w1');
  await ready(laptop);
  await laptop.locator(`[data-team-actor="${personId}"] .team-identity-dot.agent-rose`).waitFor();

  for (const [message_id, key] of [[delegated, 1], [direct, 2]]) {
    const act = (kind, args) => control('stack_act', { kind, operation_id: `${kind}-${message_id}`, message_id, args, sender: actor });
    assert.equal((await act('stack.place', { key })).status, 'committed');
    assert.equal((await act('message.fold', { folded: true })).status, 'committed');
  }
  for (const [page, name] of [[laptop, '1280-light'], [phone, '390-dark']]) {
    await page.goto(origin + '/?topic=t1');
    await ready(page);
    const byline = id => page.locator('.reply-stack[data-single=true]').locator(`.message-card[data-id="${id}"] .message-folded .folded-author`);
    const foldedByline = byline(delegated);
    await foldedByline.waitFor();
    assert.match(await foldedByline.textContent(), /fable.*for fixture-other-person/i);
    const fill = node => node.evaluate(el => getComputedStyle(el).backgroundColor);
    const ordinary = await fill(byline(direct));
    assert.notEqual(ordinary, 'rgba(0, 0, 0, 0)', 'the ordinary folded name keeps its tint');
    assert.equal(await fill(foldedByline), 'rgba(0, 0, 0, 0)', 'the folded writer’s name stays plain');
    assert.equal(await fill(foldedByline.locator('.delegated-for')), ordinary, 'the folded author pill wears the chosen tint');
    await shot(page, `people-colours-${name}-folded`);
  }
  process.stdout.write('PASS private people picker, reset, recolouring across tabs, author attribution, own card, Reader, outcome and Team\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await closed;
}

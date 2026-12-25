import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, only = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit } = fixtureControl(fixture);
const agents = ['aim-lead', 'aim-ux', 'fable', 'warp'];
const old = 'Which version should we move to?';
const looks = ['black', 'paper', 'black-phone'];

async function commit(request) {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
}

function luminance(channels) {
  return channels.map(channel => {
    const n = channel / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
}

async function checkLine(line, card, width) {
  const box = await line.boundingBox(), cardBox = await card.boundingBox();
  assert.ok(box.x >= cardBox.x && box.x + box.width <= cardBox.x + cardBox.width);
  assert.ok(box.x + box.width <= width);
  const contrast = await line.evaluate(node => {
    const channels = color => color.match(/[\d.]+/g).slice(0, 3).map(Number);
    const background = channels(getComputedStyle(node.closest('.message-card')).backgroundColor);
    const ink = [...node.querySelectorAll('span, strong, button:not([hidden])')]
      .map(el => channels(getComputedStyle(el).color));
    return { background, ink };
  });
  const backdrop = luminance(contrast.background);
  for (const rgb of contrast.ink) {
    const fg = luminance(rgb);
    assert.ok((Math.max(backdrop, fg) + 0.05) / (Math.min(backdrop, fg) + 0.05) >= 4.5);
  }
}

async function scenario(browser, origin, engine, look) {
  const width = look === 'black' ? 1180 : 390;
  const mobile = width === 390;
  const name = `${engine}-${look}`;
  const topic = 'edit-asks-' + name;
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Planning notes' }] });
  const seed = async (suffix, post_args = {}) => (await commit({
    method: 'agent_message', sender: 'person', topic_id: topic, operation_id: topic + '-' + suffix,
    body: old, whole_topic: true, read: true, post_args,
  })).message_id;
  const outward = await seed('ask'), optedOut = await seed('quiet');
  const whisper = await seed('private', { whisper: true, addressees: [agents[1]] });
  const original = await seed('original-ask', { intent: 'ask', addressees: ['aim-ux', 'warp'] });

  const options = { viewport: { width, height: 960 }, hasTouch: mobile, isMobile: mobile,
    colorScheme: look === 'paper' ? 'light' : 'dark' };
  const context = await browser.newContext(options);
  await context.addInitScript(value => localStorage.setItem('theseus-look', value), look === 'paper' ? 'paper' : 'black');
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  const address = origin + '/?topic=' + topic;
  const ready = async tab => {
    await tab.locator('body[data-ready=true]').waitFor();
    await tab.waitForFunction(() => !document.querySelector('#messages').inert);
  };
  const press = locator => mobile ? locator.tap() : locator.click();
  const open = async (tab, id) => {
    const card = tab.locator(`.message-card[data-id="${id}"]`).first();
    const preview = card.locator(':scope > .message-preview');
    const position = { x: 50, y: 10 };
    await (mobile ? preview.tap({ position }) : preview.click({ position }));
    const field = card.locator('.message-edit-in-card .message-edit-field');
    try {
      await field.waitFor();
    } catch (error) {
      const details = await tab.evaluate(() => ({
        status: document.querySelector('#app-status').textContent,
        reader: document.querySelector('#reader').open,
      }));
      throw Error(JSON.stringify({ name, id, ...details }), { cause: error });
    }
    return { card, field, line: card.locator('.message-edit-asks'), words: card.locator('.message-edit-asks [role=status]') };
  };
  const save = async (tab, { card, field }) => {
    const response = tab.waitForResponse(reply => {
      try { return reply.request().postDataJSON()?.kind === 'message.edit'; } catch { return false; }
    });
    await press(card.getByRole('button', { name: 'Done' }));
    const reply = await response, receipt = await reply.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    await field.waitFor({ state: 'detached' });
    return reply.request().postDataJSON().args;
  };
  try {
    await page.goto(address);
    await ready(page);
    const edit = await open(page, outward);
    assert.equal(await edit.line.isVisible(), false);
    await edit.field.fill(old + ' @aim-le');
    assert.equal(await edit.line.isVisible(), false);
    await edit.field.fill(old + ' @aim-lead can you check?');
    assert.equal(await edit.words.textContent(), 'Saving also asks aim-lead.');
    const dont = edit.line.getByRole('button', { name: "Don't ask" });
    assert.ok((await dont.boundingBox()).height >= 44);
    await checkLine(edit.line, edit.card, width);

    await edit.field.fill(old + ' @aim-lead @aim-ux @fable');
    assert.equal(await edit.words.textContent(), 'Saving also asks aim-lead, aim-ux and fable.');
    await edit.field.fill(old + ' @aim-lead @aim-ux @fable @warp');
    assert.equal(await edit.words.textContent(), 'Saving also asks aim-lead, aim-ux and 2 more.');
    await checkLine(edit.line, edit.card, width);
    await edit.field.fill(old + ' @aim-lead in prose. `@fable` is code.\n\n> @aim-ux is quoted.');
    assert.equal(await edit.words.textContent(), 'Saving also asks aim-lead.');
    assert.deepEqual((await save(page, edit)).asks, ['aim-lead']);
    await edit.card.getByRole('img', { name: 'Waiting for a reply' }).waitFor();
    assert.equal(await edit.card.locator('.message-edit-to').textContent(), 'To aim-lead (asked in an edit)');

    const remove = await open(page, outward);
    await remove.field.fill(old);
    assert.equal(await remove.line.isVisible(), false);
    assert.equal('asks' in await save(page, remove), false);
    const readd = await open(page, outward);
    await readd.field.fill(old + ' @aim-lead again');
    assert.equal(await readd.line.isVisible(), false);
    assert.equal('asks' in await save(page, readd), false);

    let off = await open(page, optedOut);
    const draftKept = page.waitForResponse(reply => {
      try { return reply.request().postDataJSON()?.kind === 'message.edit_draft'; } catch { return false; }
    });
    await off.field.fill(old + ' @fable knows the history.');
    await press(off.line.getByRole('button', { name: "Don't ask" }));
    assert.equal(await off.words.textContent(), "Saving won't ask fable.");
    const on = off.line.getByRole('button', { name: 'Ask', exact: true });
    assert.ok((await on.boundingBox()).height >= 44);
    await checkLine(off.line, off.card, width);
    await draftKept;
    await page.reload();
    await ready(page);
    off = await open(page, optedOut);
    assert.equal(await off.words.textContent(), "Saving won't ask fable.");
    await off.card.screenshot({ path: join(output, name + '-dont-ask.png') });
    await press(off.line.getByRole('button', { name: 'Ask', exact: true }));
    assert.equal(await off.words.textContent(), 'Saving also asks fable.');
    await press(off.line.getByRole('button', { name: "Don't ask" }));
    assert.equal('asks' in await save(page, off), false);
    await off.card.getByText('No agent notified', { exact: true }).waitFor();

    const privateEdit = await open(page, whisper);
    await privateEdit.field.fill(old + ' @aim-lead would know.');
    assert.equal(await privateEdit.words.textContent(), "aim-lead won't see this. A whisper stays between you and aim-ux.");
    assert.equal(await privateEdit.line.locator('button').isVisible(), false);
    assert.equal('asks' in await save(page, privateEdit), false);

    const extra = await open(page, original);
    await extra.field.fill(old + ' @aim-lead can you check too?');
    assert.deepEqual((await save(page, extra)).asks, ['aim-lead']);
    const dossier = page.locator(`.reply-stack[data-stack="${original}"]`);
    const waiting = dossier.getByRole('img', { name: 'Waiting for a reply' }).filter({ visible: true });
    await waiting.waitFor();
    const reply = async sender => commit({ method: 'agent_message', sender, topic_id: topic,
      operation_id: topic + '-answered-' + sender, reply_to: original, reply_without_quote: 'Whole fixture question.',
      body: 'I checked it.', addressees: ['fixture-person'], intent: 'tell' });
    const addedReply = await reply('aim-lead');
    await page.locator(`.message-card[data-id="${addedReply.message_id}"]`).first().waitFor({ state: 'attached' });
    await waiting.first().waitFor();
    const pending = dossier.locator('.stack-pending-recipients:visible');
    assert.equal(await pending.textContent(), 'aim-ux, warp');
    await reply('aim-ux');
    await pending.filter({ hasText: /^warp$/ }).waitFor();
    await reply('warp');
    await waiting.first().waitFor({ state: 'hidden' });
    process.stdout.write(name + ' passed\n');
  } finally {
    await context.close();
  }
}

try {
  const { origin } = await control({ method: 'ready' });
  for (const member of agents) {
    await commit({ method: 'outcome_change', operation_id: 'edit-asks-member-' + member,
      workspace_id: 'w1', sender: 'fixture-person', member, present: true });
  }
  for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]]) {
    if (!looks.some(look => new RegExp(only).test(`${engine}-${look}`))) continue;
    const browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const look of looks) {
        if (new RegExp(only).test(`${engine}-${look}`)) await scenario(browser, origin, engine, look);
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  const status = await exit;
  assert.equal(status.code, 0);
}

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, only] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const cynthia = 'p-' + '1'.repeat(32);
const other = 'p-' + '2'.repeat(32);
try {
  for (const theme of only ? [only] : ['light', 'dark', 'touch']) {
    const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--opaque-people-637']);
    const fixture = fixtureControl(child);
    const touch = theme === 'touch';
    const context = await browser.newContext({
      viewport: touch ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      colorScheme: theme === 'dark' ? 'dark' : 'light', hasTouch: touch, isMobile: touch,
    });
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const { origin, actor, agent } = await fixture.control({ method: 'ready' });
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const post = async (sender, key, body) => {
        const result = await fixture.control({ method: 'agent_message', sender, join: true, whole_topic: true,
          operation_id: '659-' + key, body, post_args: { divergence_reason: 'Isolated mention check.' } });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result.message_id;
      };
      await post(cynthia, 'cynthia', 'Please share the final proof.');
      await post(other, 'other', 'I have the revised copy.');
      await fixture.control({ method: 'actor_name', actor_id: other, name: agent });
      const parent = await post(agent, 'parent', 'I can mark the proof this afternoon.');
      const open = async () => {
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await page.locator('#participants').getByText(/Cynthia/i).first().waitFor();
      };
      const send = async (field, button, names) => {
        const body = await field.inputValue();
        const receipt = page.waitForResponse(response => {
          try { return response.request().postDataJSON()?.kind === 'message.send'; }
          catch { return false; }
        });
        await button.click();
        const committed = await (await receipt).json();
        assert.equal(committed.status, 'committed', JSON.stringify(committed));
        const id = committed.result.message_id;
        const source = await fixture.control({ method: 'agent_view', actor, name: 'source',
          args: { source_ref: { kind: 'message', id } } });
        assert.deepEqual(source.addressees.map(name => typeof name === 'string' ? name : name.actor_id), names);
        assert.equal(source.body, body);
        return source.source_ref.id;
      };
      const addressed = async (person, id) => {
        const view = await fixture.control({ method: 'agent_view', actor: person, name: 'attention' });
        return view.latest_addressed.some(row => row.message.id === id);
      };

      await open();
      const field = page.locator('#inline-writing-body'), submit = page.locator('#inline-send');
      const issue = page.locator('#inline-composer .mention-issue');
      for (const spelling of ['cynthia', 'Cynthia', 'CYNTHIA']) {
        await field.fill(`@${spelling} Please check the ${spelling} proof.`);
        await page.getByText('To Cynthia', { exact: true }).waitFor();
        assert.equal(await addressed(cynthia, await send(field, submit, [cynthia])), true, spelling);
      }
      await field.fill(`@${agent} Your copy is ready.`);
      assert.equal(await addressed(other, await send(field, submit, [agent])), false, 'the agent handle wins');
      console.log(`PASS ${theme} exact casing, notices and agent priority`);

      await field.fill('@nobody Please read this when you can.');
      await issue.getByText('@nobody isn’t anyone in this topic.', { exact: true }).waitFor();
      await page.screenshot({ path: join(output, theme + '-unmatched.png') });
      await send(field, submit, []);

      await fixture.control({ method: 'actor_name', actor_id: other, name: 'cYnThIa' });
      await open();
      const ambiguous = 'More than one person matches @cynthia.';
      await field.fill('@cynthia Please check the first set.');
      await issue.getByText(ambiguous, { exact: true }).waitFor();
      await page.screenshot({ path: join(output, theme + '-ambiguous.png') });
      const unaddressed = await send(field, submit, []);
      assert.equal(await addressed(cynthia, unaddressed), false);
      assert.equal(await addressed(other, unaddressed), false);

      await field.fill('@cynthia Please check the second set.');
      await issue.getByText(ambiguous, { exact: true }).waitFor();
      const choose = issue.getByRole('button', { name: 'Choose…' });
      if (touch) {
        const { width, height } = await choose.boundingBox();
        assert.ok(width >= 44 && height >= 44, 'Choose has a 44px touch target');
        await choose.tap();
        await page.locator('#inline-recipient-sheet[open]').waitFor();
      } else {
        await choose.focus();
        await choose.press('Enter');
      }
      const choices = page.locator('#inline-recipient-chips button.choice-chip');
      const firstTwo = await choices.evaluateAll(rows => rows.slice(0, 2).map(row => row.dataset.name));
      assert.deepEqual(new Set(firstTwo), new Set([cynthia, other]));
      const picked = page.locator(`#inline-recipient-chips button[data-name="${cynthia}"]`);
      if (touch) await picked.tap();
      else await picked.click();
      await issue.waitFor({ state: 'hidden' });
      if (touch) await page.locator('#inline-recipient-done').tap();
      await page.locator('#inline-who-done').click();
      assert.equal(await addressed(cynthia, await send(field, submit, [cynthia])), true, 'To resolves the ambiguity');

      if (touch) { console.log('PASS touch Choose opens the picker and addresses the selected person'); continue; }
      const words = page.locator(`.message-card[data-id="${parent}"] > .message-preview`);
      await words.click();
      const inline = page.locator(`[id="reply-${parent}-writing-body"]`);
      await inline.fill('@no-such-person Here is an inline reply.');
      await page.locator('.card-reply-composer .mention-issue')
        .getByText('@no-such-person isn’t anyone in this topic.', { exact: true }).waitFor();
      await words.click();
      const reader = page.locator('#reader[open]');
      const reply = reader.locator('#writing-body');
      await reply.fill('@cynthia This is a reply in the reader.');
      await reader.getByText(ambiguous, { exact: true }).waitFor();
      await reader.getByRole('button', { name: 'Choose…' }).click();
      await reader.locator(`#recipient-chips button[data-name="${other}"]`).click();
      await reader.locator('.mention-issue').waitFor({ state: 'hidden' });
      await reader.locator('#who-done').click();
      await reply.fill('@cynthi This name is missing a letter.');
      await reader.getByText('@cynthi isn’t anyone in this topic.', { exact: true }).waitFor();
      await reply.fill('Please check the third proof.');
      await reader.locator('.mention-issue').waitFor({ state: 'hidden' });
      await reply.fill('@cynthia Please read this reply.');
      const replyId = await send(reply, reader.locator('#send-reply'), [other]);
      assert.equal(await addressed(other, replyId), true, 'Choose replaces the reply’s offered recipient');
      assert.equal(await addressed(cynthia, replyId), false, 'the other Cynthia receives no notice');

      assert.deepEqual(errors, []);
      console.log(`PASS ${theme} unresolved and ambiguous mentions, including inline and Reader replies`);
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, theme + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally {
  await browser.close();
}

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, variant = 'all'] = process.argv.slice(2);
const before = process.argv.includes('--before');
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commits = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const report = [];
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    const name = [width, theme].join('-');
    if (variant !== 'all' && variant !== name) continue;
    const topic = 'pending-ask-' + name;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop questions' }] });
    const post = (key, body, fields) => commits({
      method: 'agent_message', operation_id: topic + key, topic_id: topic,
      whole_topic: true, body, ...fields,
    });
    const { message_id: root } = await post('-first', 'When does the workshop open?', { sender: 'person' });
    await post('-old-answer', 'The workshop opens at nine.', { sender: agent, join: true, post_args: {
      reply_to: root, addressees: [actor], intent: 'tell', reply_without_quote: 'The workshop opening time.',
    } });
    await commits({
      method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
      operation_id: topic + '-cover', args: { nature: 'Question', stands: 'The workshop opens at nine.' },
    });
    await commits({
      method: 'stack_act', kind: 'stack.level', sender: actor, message_id: root,
      operation_id: topic + '-fold', args: { level: 'folded' },
    });
    const inline = width === 1280;
    const reducedMotion = theme === 'dark' ? 'reduce' : 'no-preference';
    const context = await browser.newContext({
      viewport: { width, height: 980 }, colorScheme: theme, reducedMotion, hasTouch: width === 390,
    });
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage();
      const views = [];
      const pageErrors = [];
      page.setDefaultTimeout(8_000);
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/view') views.push(request.postDataJSON()?.name);
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const dossier = page.locator(`#messages .reply-stack[data-dossier="${root}"]`);
      const pair = dossier.locator('.stack-answer-pair');
      await pair.getByText('The workshop opens at nine.', { exact: true }).waitFor();
      assert.equal(await dossier.getAttribute('data-fold'), 'folded');

      const cover = dossier.locator('.dossier-cover');
      const field = cover.locator('.cover-ask-field:enabled');
      const question = 'Which room is the workshop in?';
      await field.fill(question);
      let send = cover.getByRole('button', { name: 'Ask', exact: true });
      if (inline) {
        await cover.getByRole('button', { name: 'Open in composer ↗', exact: true }).click();
        await page.locator(`#reply-${root}-writing-body`).waitFor();
        send = page.locator(`#reply-${root}-send`);
      }
      const response = page.waitForResponse(receipt => {
        if (receipt.request().method() !== 'POST') return false;
        return receipt.request().postDataJSON()?.kind === 'message.send';
      });
      if (width === 390) await send.tap();
      else await send.click();
      const sent = await (await response).json();
      assert.equal(sent.status, 'committed', JSON.stringify(sent));
      const pending = dossier.locator('.stack-pending-question');
      if (before) {
        await dossier.locator('.stack-record-preview').getByText(question, { exact: true }).waitFor();
        assert.ok(await pair.getByText('The workshop opens at nine.', { exact: true }).isVisible());
        assert.equal(await pending.count(), 0);
        assert.equal(await pair.getByText('The workshop opens at nine.', { exact: true }).count(), 1);
      } else {
        await pending.waitFor();
        assert.match(await pending.textContent(), /You asked:.*Which room is the workshop in\?/);
        assert.ok((await pending.textContent()).includes(agent));
        assert.equal(await pending.locator('.item-waiting > span').count(), 3);
        assert.equal(await pending.locator('.item-waiting > span').first().evaluate(dot => getComputedStyle(dot).animationName),
          reducedMotion === 'reduce' ? 'none' : 'item-waiting');
        assert.equal(await dossier.getByText(question, { exact: true }).filter({ visible: true }).count(), 1);
        assert.equal(await pair.getByText('The workshop opens at nine.', { exact: true }).count(), 0);
        assert.ok(await pending.evaluate(row => row.previousElementSibling.classList.contains('stack-replies')));
        const open = pending.getByRole('button', { name: /You asked:.*Which room/ });
        const edit = pending.getByRole('button', { name: 'Edit your question' });
        await open.waitFor();
        assert.equal(await open.getAttribute('aria-expanded'), 'false');
        const opacity = () => edit.evaluate(button => getComputedStyle(button).opacity);
        if (width === 390) assert.equal(await opacity(), '1');
        else {
          await page.mouse.move(1, 1);
          await page.locator('#main').focus();
          assert.equal(await opacity(), '0', 'Edit stays quiet while the row has neither hover nor focus');
          await open.hover();
          assert.equal(await opacity(), '1');
          await page.mouse.move(1, 1);
          await open.focus();
          assert.equal(await opacity(), '1');
        }
        const size = await edit.boundingBox();
        assert.ok(size.width >= 44 && size.height >= 44, 'Edit has a 44 by 44 pixel target');
        const face = await edit.locator('.choice-chip').evaluate(chip => ({
          height: chip.getBoundingClientRect().height, outline: getComputedStyle(chip).borderTopStyle,
        }));
        assert.deepEqual(face, { height: width === 390 ? 44 : 28, outline: 'solid' });
      }
      assert.equal(await dossier.getAttribute('data-fold'), 'folded');
      const throughSend = [...views];
      await dossier.screenshot({ path: join(output, name + '-pending.png') });

      const laterNote = !before && inline && theme === 'dark'
        ? await post('-later-note', 'I will leave a sign on the entrance.', { sender: 'person', post_args: {
          reply_to: root, reply_without_quote: 'Add a note without asking a further question.',
        } })
        : null;
      let savedQuestion = question, direct;
      if (!before) {
        const link = pending.getByRole('link', { name: /^Replied\b/ });
        if (laterNote) {
          const untouched = await post('-unaddressed', 'I heard the workshop opens at nine.', {
            sender: 'fixture-outside-agent', join: true, post_args: {
              reply_to: root, addressees: [actor], intent: 'tell', reply_without_quote: 'An agent the Ask did not name.',
            },
          });
          await dossier.locator(`[data-id="${untouched.message_id}"]`).waitFor({ state: 'attached' });
          assert.equal(await link.count(), 0, 'a reply from another agent does not appear below this Ask');
        }

        const replyWords = 'The doors open at nine as well. Use the entrance by the courtyard when you arrive. The volunteers will be waiting there to show you where to leave your coat and materials.';
        const separate = await post('-elsewhere', replyWords, { sender: agent, post_args: {
          reply_to: laterNote?.message_id ?? root, addressees: [actor], intent: 'tell',
          reply_without_quote: laterNote ? 'Reply to the later entrance note.' : 'Answer the older opening question.',
        } });
        await dossier.locator(`[data-id="${separate.message_id}"]`).waitFor({ state: 'attached' });
        assert.equal(await link.count(), 1, 'the waiting Ask has one link to the addressed agent’s reply');
        assert.equal(await pending.locator('.item-waiting > span').count(), 3, 'the Ask still waits');
        assert.match(await link.textContent(), /^Replied .+: “The doors open at nine as well\./);
        assert.ok(await link.locator('time').getAttribute('datetime'), 'the reply has a machine-readable time');
        assert.ok(await link.locator('.stack-pending-elsewhere-summary').evaluate((summary, narrow) => {
          const style = getComputedStyle(summary);
          return narrow ? style.webkitLineClamp === '2' && summary.scrollHeight > summary.clientHeight
            : style.textOverflow === 'ellipsis' && summary.scrollWidth > summary.clientWidth;
        }, width === 390), 'a long preview is clipped to one line on desktop and two on mobile');
        const destination = new URL(await link.getAttribute('href'), origin);
        assert.equal(destination.searchParams.get('topic'), topic);
        assert.equal(destination.searchParams.get('message'), separate.message_id);
        assert.ok(await link.evaluate(element => {
          const bounds = element.getBoundingClientRect();
          return bounds.width > 0 && bounds.right <= document.documentElement.clientWidth
            && bounds.height >= 44;
        }), 'the link fits at both widths and has a 44px target');
        await dossier.screenshot({ path: join(output, name + '-reply-elsewhere.png') });
        await pending.screenshot({ path: join(output, name + '-reply-preview.png') });

        if (width === 390) await link.tap();
        else if (theme === 'dark') await link.press('Enter');
        else await link.click();
        await page.waitForFunction(id => document.activeElement?.closest('[data-id]')?.dataset.id === id,
          separate.message_id);
        assert.ok(await dossier.getByText(replyWords, { exact: true })
          .filter({ visible: true }).count(), 'the link opens the exact reply');
        // The opening preview includes two replies. The case with a later
        // note and two agents keeps the already loaded Ask in view.
        if (!laterNote) {
          await page.reload();
          await page.locator('body[data-ready=true]').waitFor();
        }
        await link.waitFor();
        assert.equal(await dossier.getAttribute('data-fold'), 'folded', 'the link does not change the saved fold');
        assert.equal(await pending.locator('.item-waiting > span').count(), 3, 'opening the reply does not answer the Ask');

        const id = sent.result.message_id;
        const entry = dossier.locator(`[data-id="${id}"]`);
        const opener = pending.getByRole('button', { name: /You asked:.*Which room/ });
        const edit = pending.getByRole('button', { name: 'Edit your question' });
        if (width === 390 && theme === 'light') {
          await opener.tap();
          await entry.locator('.message-preview').waitFor();
          await dossier.screenshot({ path: join(output, name + '-question-card.png') });
          await page.reload();
          await page.locator('body[data-ready=true]').waitFor();
        } else if (width === 1280 && theme === 'dark') {
          await opener.press('Enter');
          await entry.locator('.message-preview').waitFor();
          assert.equal(await entry.evaluate(card => card.contains(document.activeElement)), true);
          await dossier.screenshot({ path: join(output, name + '-question-card.png') });
          // Keep the named Ask loaded. This case has more later replies than
          // the opening preview returns after a reload.
          const level = dossier.locator(':scope > .stack-toggle');
          await level.click();
          await page.waitForFunction(id => document.querySelector(`[data-dossier="${id}"]`)?.dataset.fold === 'open', root);
          await level.click();
          await opener.waitFor();
        } else if (width === 1280) {
          await opener.click();
          await entry.locator('.message-preview').waitFor();
          await dossier.screenshot({ path: join(output, name + '-question-card.png') });
          await page.reload();
          await page.locator('body[data-ready=true]').waitFor();
        }
        let releaseChanges;
        if (laterNote) {
          // Core holds the question against new replies once Edit opens. A
          // reply can already be committed while this browser is still
          // showing the pending question.
          const changesCanArrive = new Promise(resolve => { releaseChanges = resolve; });
          await page.route('**/api/view', async route => {
            const view = route.request().postDataJSON();
            if (view?.name === 'changes') await changesCanArrive;
            await route.continue();
          });
          direct = await post('-answer', 'The workshop is in Room Four.', { sender: agent, post_args: {
            reply_to: id, addressees: [actor], intent: 'tell',
            reply_without_quote: 'Answer the workshop question.',
          } });
        }
        if (width === 390) await edit.tap();
        else if (theme === 'dark') await opener.press('e');
        else {
          await opener.hover();
          await edit.click();
        }
        const field = entry.locator('.message-edit-in-card .message-edit-field');
        await field.waitFor();
        const original = await field.evaluate(el => el.value);
        assert.ok(original.endsWith(question), 'Edit opens the question and its original reply basis');
        assert.equal(await field.evaluate(input => input === document.activeElement), true);
        assert.equal(await dossier.getAttribute('data-fold'), 'folded', 'only this question unfolds');
        assert.equal(await pending.locator('.stack-answer-waiting').isVisible(), true);
        assert.equal(await pending.evaluate(row => row.previousElementSibling.dataset.id), id);
        assert.equal(await link.isVisible(), true);
        assert.equal(await page.locator('#reader').evaluate(reader => reader.open), false);
        await dossier.screenshot({ path: join(output, name + '-editing-question.png') });
        savedQuestion = 'Which room is the Saturday workshop in?';
        await field.fill(original.slice(0, -question.length) + savedQuestion);
        if (laterNote) {
          await field.press('End');
          await field.press('Shift+ArrowLeft');
          const selected = input => [input.selectionStart, input.selectionEnd];
          const beforeAnswer = await field.evaluate(selected);
          assert.equal(beforeAnswer[1] - beforeAnswer[0], 1, 'the edit has a selection before the answer arrives');
          releaseChanges();
          await pending.waitFor({ state: 'detached' });
          assert.equal(await entry.evaluate(card => card.parentElement.matches('.reply-stack')), true,
            'the answer keeps the opened question in its place');
          assert.equal(await field.evaluate(input => input === document.activeElement), true);
          assert.deepEqual(await field.evaluate(selected), beforeAnswer, 'the answer keeps the editor selection');
          assert.ok((await field.evaluate(el => el.value)).endsWith(savedQuestion));
        }
        const saving = page.waitForResponse(response => response.request().method() === 'POST' &&
          response.request().postDataJSON()?.kind === 'message.edit');
        const save = entry.getByRole('button', { name: 'Done' });
        if (width === 390) await save.tap();
        else await save.click();
        const correction = await (await saving).json();
        assert.equal(correction.status, 'committed', JSON.stringify(correction));
        assert.equal(correction.result.message_id, id);
        assert.equal(correction.result.revision, 2);
        await field.waitFor({ state: 'detached' });
        await entry.getByText(savedQuestion, { exact: true }).waitFor();
        if (!direct) assert.equal(await pending.locator('.item-waiting > span').count(), 3, 'the correction leaves the Ask waiting');
        await page.reload();
        await page.locator('body[data-ready=true]').waitFor();
      }

      direct ??= await post('-answer', 'The workshop is in Room Four.', { sender: agent, post_args: {
        reply_to: sent.result.message_id, addressees: [actor], intent: 'tell',
        reply_without_quote: 'Answer the most recent workshop question.',
      } });
      await dossier.locator(`[data-id="${direct.message_id}"]`).waitFor({ state: 'attached' });
      await pending.waitFor({ state: 'detached' });
      assert.equal(await dossier.locator('.stack-pending-elsewhere').count(), 0);
      if (!laterNote) {
        await pair.getByText('The workshop is in Room Four.', { exact: true }).waitFor();
        assert.ok((await pair.textContent()).includes(savedQuestion));
      }
      if (!before && width === 1280 && theme === 'dark') {
        const other = 'fixture-outside-agent';
        await post('-second-agent', 'I can help with the workshop.', { sender: other, post_args: {
          reply_to: root, reply_without_quote: 'Join the workshop dossier.',
        } });
        await post('-both', 'Can you both check the projector?', { sender: 'person', post_args: {
          reply_to: root, addressees: [agent, other], intent: 'ask', reply_without_quote: 'Ask both workshop agents.',
        } });
        await pending.getByText('Can you both check the projector?', { exact: true }).waitFor();
        const names = await pending.locator('.stack-pending-recipients').textContent();
        assert.ok(names.includes(agent) && names.includes(other));
        await dossier.screenshot({ path: join(output, name + '-two-agents.png') });
        const newer = await post('-newer', 'Can I open the room early?', { sender: 'person', post_args: {
          reply_to: root, addressees: [agent], intent: 'ask', reply_without_quote: 'Ask about early access.',
        } });
        await pending.getByText('Can I open the room early?', { exact: true }).waitFor();
        const late = await post('-late-answer', 'Confirming the workshop starts at nine.', { sender: agent, post_args: {
          reply_to: root, addressees: [actor], intent: 'tell', reply_without_quote: 'Confirm the opening time.',
        } });
        await dossier.locator(`[data-id="${late.message_id}"]`).waitFor({ state: 'attached' });
        await page.reload();
        await page.locator('body[data-ready=true]').waitFor();
        await dossier.locator(`[data-id="${late.message_id}"]`).waitFor({ state: 'attached' });
        await pending.getByText('Can I open the room early?', { exact: true }).waitFor();
        await post('-newer-answer', 'Yes, by eight.', { sender: agent, post_args: {
          reply_to: newer.message_id, addressees: [actor], intent: 'tell', reply_without_quote: 'Answer the access question.',
        } });
        await pair.getByText('Yes, by eight.', { exact: true }).waitFor();
        assert.equal(await pending.count(), 0);
        const last = await post('-last-old-answer', 'The opening time is still nine.', { sender: agent, post_args: {
          reply_to: root, addressees: [actor], intent: 'tell', reply_without_quote: 'Confirm the older answer.',
        } });
        await dossier.locator(`[data-id="${last.message_id}"]`).waitFor({ state: 'attached' });
        assert.ok(await pair.getByText('Yes, by eight.', { exact: true }).isVisible());
        assert.equal(await pending.count(), 0);
      }
      if (!before && width === 1280 && theme === 'light') {
        const question = 'Can we use the courtyard this weekend?';
        const { message_id: first } = await post('-root-question', question, { sender: 'person',
          post_args: { addressees: [agent], intent: 'ask' } });
        await post('-root-note', 'It has an accessible entrance.', { sender: 'person',
          post_args: { reply_to: first, reply_without_quote: 'Add an entrance detail.' } });
        await commits({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: first,
          operation_id: topic + '-root-cover', args: { nature: 'Question', stands: 'Weekend access is being checked.' } });
        await commits({ method: 'stack_act', kind: 'stack.level', sender: actor, message_id: first,
          operation_id: topic + '-root-fold', args: { level: 'folded' } });
        await page.reload();
        await page.locator('body[data-ready=true]').waitFor();
        const rootDossier = page.locator(`#messages .reply-stack[data-dossier="${first}"]`);
        const rootWait = rootDossier.locator('.stack-pending-question');
        const rootEntry = rootDossier.locator(`[data-id="${first}"]`);
        await rootWait.getByRole('button', { name: /You asked:.*courtyard/ }).press('e');
        const edit = rootEntry.locator('.message-edit-in-card .message-edit-field');
        await edit.waitFor();
        assert.equal(await edit.evaluate(el => el.value), question);
        assert.equal(await rootWait.evaluate(row => row.previousElementSibling.dataset.id), first);
        assert.equal(await rootDossier.getAttribute('data-fold'), 'folded');
        await edit.press('Escape');
        await edit.waitFor({ state: 'detached' });
        await rootEntry.getByText(question, { exact: true }).filter({ visible: true }).first().waitFor();
      }
      assert.deepEqual(pageErrors, []);
      report.push({ name, inline, reducedMotion, throughSend, answeredDuringEdit: Boolean(laterNote) });
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}

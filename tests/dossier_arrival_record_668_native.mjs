import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
const only = process.argv[3];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  if (output) await mkdir(output, { recursive: true });
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    const label = `${width}-${theme}`, topic = `record-668-${label}`;
    if (only && only !== label) continue;
    const mobile = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 },
      hasTouch: mobile, colorScheme: theme, reducedMotion: mobile ? 'reduce' : 'no-preference' });
    if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop decisions' }] });
    let serial = 0;
    const post = async (sender, body, { parent, exchange, read = false } = {}) => {
      const receipt = await control({ method: 'agent_message', operation_id: `${topic}-${++serial}`,
        sender, topic_id: topic, join: sender !== 'person', whole_topic: true, read, body, post_args: {
          ...(parent && { reply_to: parent, reply_without_quote: 'An answer to the whole message.' }),
          ...(exchange && { exchange }),
          ...(sender !== 'person' && { intent: 'tell', addressees: [actor] }),
        } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    const other = 'fixture-outside-agent';
    const root = await post('person', 'Plans for the workshop');
    const oldA = await post(agent, 'The first room plan', { parent: root, exchange: 'Rooms', read: true });
    const oldB = await post(other, 'The first signs plan', { parent: root, exchange: 'Signs', read: true });
    const latestA = await post(agent, 'The rooms are confirmed', { parent: oldA, read: true });
    const latestB = await post(other, 'The signs are confirmed', { parent: oldB, read: true });
    await page.goto(`${origin}/?topic=${topic}`);
    await page.locator('body[data-ready=true]').waitFor();
    const stack = page.locator(`.reply-stack[data-stack="${root}"]`);
    const card = id => stack.locator(`.message-card[data-id="${id}"]`);
    const record = stack.locator(':scope > .stack-record-toggle');
    const press = target => mobile ? target.tap() : target.click();
    await stack.waitFor();
    const first = await post(agent, 'One more room update', { parent: latestA });
    await card(first).waitFor();
    assert.equal(await record.getByText('3 earlier messages', { exact: true }).isVisible(), true,
      'the first live arrival gives earlier read cards a Record');
    for (const id of [latestA, latestB, first]) await card(id).waitFor();
    assert.equal(await card(oldA).isVisible(), false);
    assert.equal(await card(oldB).isVisible(), false);
    assert.equal(await stack.locator('.reply-echo').count(), 0, 'echo rows stay out of the live cards');
    if (output) await page.screenshot({ path: join(output, `${label}-earlier.png`) });
    await press(record);
    await stack.getByText('Exchanges · 2', { exact: true }).waitFor();
    assert.equal(await record.getAttribute('aria-expanded'), 'true');
    assert.equal(await stack.getByRole('button', { name: /Rooms/ }).count(), 1);
    if (output) await page.screenshot({ path: join(output, `${label}-exchanges.png`) });
    await press(record);
    await press(stack.locator(':scope > .stack-toggle'));
    await record.getByText('Record · 3', { exact: true }).waitFor();
    assert.match(await record.innerText(), /first signs plan/);
    if (output) await page.screenshot({ path: join(output, `${label}-closed.png`) });
    await press(stack.locator(':scope > .stack-toggle'));

    // A real read-through receipt can release these cards for a later arrival.
    // The receipt alone leaves both cards where they were.
    const watchRead = id => page.waitForResponse(response => {
      const request = response.request();
      if (!request.url().endsWith('/api/command') || request.method() !== 'POST') return false;
      const command = request.postDataJSON();
      return command.kind === 'topic.read_through' && command.args.seen_revisions?.[id] === 1;
    });
    // Hold read receipts while the burst arrives, then let the browser
    // settle the real receipts through the fixture's usual write path.
    let releaseReads;
    const pendingReads = new Promise(resolve => { releaseReads = resolve; });
    await page.route('**/api/command', async route => {
      if (route.request().postDataJSON()?.kind === 'topic.read_through') await pendingReads;
      await route.continue();
    });
    const labelText = () => record.locator('.stack-record-label').textContent();
    const prime = await post(other, 'One more sign update', { parent: latestB });
    await card(prime).waitFor();
    const beforeBurst = await labelText();
    const burst = [];
    for (const [index, sender] of [agent, other, agent, other].entries()) {
      const id = await post(sender, `Unread arrival ${index + 1}`, { parent: sender === agent ? latestA : latestB });
      await card(id).waitFor();
      burst.push(id);
    }
    for (const id of burst) assert.equal(await card(id).getAttribute('data-read'), null);
    assert.equal(await labelText(), beforeBurst);
    if (output) await page.screenshot({ path: join(output, `${label}-burst.png`), fullPage: true });
    const reads = burst.map(watchRead);
    releaseReads();
    for (const [index, id] of burst.entries()) {
      await card(id).scrollIntoViewIfNeeded();
      assert.equal((await (await reads[index]).json()).status, 'committed');
    }
    assert.equal(await labelText(), beforeBurst);
    const next = await post(agent, 'Another room update', { parent: latestA });
    await card(next).waitFor();
    await card(burst[0]).waitFor({ state: 'hidden' });
    assert.equal(await card(burst[3]).isVisible(), true);
    assert.notEqual(await labelText(), beforeBurst);

    const own = await post('person', 'Can we open early?', { parent: next });
    await card(own).waitFor();
    const answer = await post(agent, 'Yes, at eight', { parent: own });
    await card(answer).waitFor();
    assert.equal(await card(own).isVisible(), true);
    assert.equal(await card(answer).evaluate(node => node.hasAttribute('data-reply-parent-visible')), true);
    if (output) await page.screenshot({ path: join(output, `${label}-answer.png`) });
    if (!mobile || theme === 'light') {
      const leaveCard = () => page.evaluate(() => {
        getSelection().removeAllRanges();
        document.activeElement.blur();
      });
      const preview = id => card(id).locator(':scope > .message-preview');
      const reference = id => stack.locator(`[data-id="${id}"][data-window-reference]`);
      const advance = async (body) => {
        const id = await post('person', body, { parent: root });
        await stack.locator(`[data-id="${id}"]`).first().waitFor();
        return id;
      };
      const guard = async (kind, open, stillHeld, close, capture = async () => {}) => {
        const id = await advance(`Keep this ${kind} card`);
        await open(id);
        await advance(`A new message while ${kind} is held`);
        assert.equal(await stillHeld(id), true, `${kind} kept its card on arrival`);
        if (output) {
          await capture(id);
          await page.screenshot({ path: join(output, `${label}-${kind.replaceAll(' ', '-')}.png`) });
        }
        await close(id);
        await leaveCard();
        await advance(`A new message after releasing ${kind}`);
        await card(id).waitFor({ state: 'hidden' });
      };
      const visible = id => card(id).isVisible();
      if (!mobile) await guard('focus', async id => {
        await preview(id).click();
        assert.equal(await card(id).evaluate(node => node.contains(document.activeElement)), true);
      }, visible, async () => {});
      await guard('selection', async id => {
        const text = preview(id).getByText('Keep this selection card', { exact: true });
        await text.scrollIntoViewIfNeeded();
        const points = await text.evaluate((node, touch) => {
          const range = document.createRange();
          range.setStart(node.firstChild, 0);
          range.setEnd(node.firstChild, 19);
          if (touch) {
            getSelection().removeAllRanges();
            getSelection().addRange(range);
          }
          const box = range.getBoundingClientRect();
          return { from: box.left + 0.2, to: box.right + 0.2, y: box.top + box.height / 2 };
        }, mobile);
        if (!mobile) {
          await page.mouse.move(points.from, points.y);
          await page.mouse.down();
          await page.mouse.move(points.to, points.y, { steps: 8 });
          await page.mouse.up();
        }
        assert.match(await page.evaluate(() => getSelection().toString()), /this selection/);
      }, async id => await visible(id) && (await page.evaluate(() => getSelection().toString())).includes('this selection'),
      async () => {}, id => preview(id).scrollIntoViewIfNeeded());
      await guard('editor', async id => {
        await preview(id).click({ button: 'right' });
        await press(page.getByRole('menuitem', { name: 'Edit', exact: true }));
        await card(id).locator('.message-edit-in-card .message-edit-field').waitFor();
      }, id => card(id).locator('.message-edit-in-card .message-edit-field').isVisible(), async id => {
        await card(id).locator('.message-edit-in-card .message-edit-field').press('Escape');
      });
      const replyField = id => page.locator(`[id="reply-${id}-writing-body"]`);
      await guard('reply composer', async id => {
        await preview(id).click({ button: 'right' });
        await press(page.getByRole('menuitem', { name: 'Reply', exact: true }));
        await replyField(id).waitFor();
      }, id => replyField(id).isVisible(), async id => {
        await replyField(id).press('Escape');
        await replyField(id).waitFor({ state: 'hidden' });
      });
      if (!mobile) await guard('pop-out', async id => {
        await preview(id).hover();
        await page.locator(`#messages .message-card[data-id="${id}"]`)
          .getByRole('button', { name: 'Pop out message', exact: true }).click();
        await reference(id).waitFor();
      }, id => reference(id).isVisible(), async id => {
        await reference(id).getByRole('button', { name: 'Bring back' }).click();
      });

      if (mobile) {
        const id = await advance('Keep this card under the phone reply sheet');
        await preview(id).click({ button: 'right' });
        await press(page.getByRole('menuitem', { name: 'Open in Reader', exact: true }));
        const sheet = page.locator('#reader[open]');
        await sheet.locator('#writing-body').waitFor();
        const fromAgent = await post(other, 'Another author sends while the sheet is open', { parent: root });
        await card(fromAgent).waitFor({ state: 'attached' });
        assert.equal(await sheet.isVisible(), true);
        if (output) await page.screenshot({ path: join(output, `${label}-reply-sheet.png`) });
        await press(sheet.locator('#reader-close'));
        await card(id).waitFor();
        if (output) await page.screenshot({ path: join(output, `${label}-reply-sheet-returned.png`) });
        await leaveCard();
        await advance('A new message after closing the phone reply sheet');
        await card(id).waitFor({ state: 'hidden' });

        const edited = await advance('Keep this card while its Reader message is edited');
        await preview(edited).click({ button: 'right' });
        await press(page.getByRole('menuitem', { name: 'Open in Reader', exact: true }));
        await sheet.locator('#writing-body').waitFor();
        await press(sheet.locator('#plus-button'));
        await press(sheet.getByRole('button', { name: 'Add note', exact: true }));
        await sheet.locator('#note-chip').waitFor();
        await page.waitForFunction(() => document.activeElement?.id === 'writing-body');
        const whileNoting = await post(other, 'A new reply arrives with an empty Reader note focused', { parent: root });
        await card(whileNoting).waitFor({ state: 'attached' });
        assert.equal(await card(edited).isVisible(), true, 'a focused empty Reader note keeps its source outside the closed Record');
        if (output) await page.screenshot({ path: join(output, `${label}-reader-note.png`) });
        await press(sheet.locator('#reader-menu'));
        await press(page.getByRole('menuitem', { name: 'Edit', exact: true }));
        const field = sheet.locator('#message-edit-field');
        await field.waitFor();
        await page.waitForFunction(() => document.activeElement?.id === 'message-edit-field');
        const whileEditing = await post(other, 'A new reply arrives while the Reader edit has focus', { parent: root });
        await card(whileEditing).waitFor({ state: 'attached' });
        assert.equal(await card(edited).isVisible(), true, 'the focus in the Reader edit keeps its source outside the closed Record');
        if (output) await page.screenshot({ path: join(output, `${label}-reader-edit.png`) });
        await press(sheet.locator('#message-edit [data-act="cancel"]'));
        await field.waitFor({ state: 'hidden' });
        await press(sheet.locator('#reader-close'));
        await card(edited).waitFor();
        await leaveCard();
        await advance('A new message after closing the Reader edit');
        await card(edited).waitFor({ state: 'hidden' });
      } else {
        const coverReceipt = await control({ method: 'stack_act', kind: 'stack.cover', message_id: root,
          sender: actor, operation_id: topic + '-cover', args: { nature: 'Build', stands: 'The workshop is ready.' } });
        assert.equal(coverReceipt.status, 'committed');
        const cover = stack.locator(':scope > .dossier-cover');
        await cover.getByRole('button', { name: 'Pop out cover' }).press('Enter');
        const openedCover = page.locator(`.message-window[data-window-cover="${root}"]`);
        await openedCover.waitFor();
        const coverCard = await advance('Keep this cover-window card');
        await openedCover.locator(`[data-floating-entry][data-id="${coverCard}"]`).waitFor();
        await advance('A new message after the card in the cover window');
        assert.equal(await reference(coverCard).isVisible(), true, 'the cover window keeps its message reference');
        if (output) await page.screenshot({ path: join(output, `${label}-window.png`) });
        await openedCover.locator('.message-window-close').click();
        await openedCover.waitFor({ state: 'detached' });
        await leaveCard();
        await advance('A new message after returning the cover');
        await card(coverCard).waitFor({ state: 'hidden' });
      }
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${label} passed`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}

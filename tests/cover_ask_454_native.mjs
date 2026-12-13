// Isolated HTTP/Core and real Chromium or WebKit. Run with --opening-only on Dev
// to compare the topic-opening request list with the same fixture and viewport.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { checkCoverAttachments } from './cover_ask_587_native.mjs';

const [out, mode, cell] = process.argv.slice(2);
assert.ok(out);
const engine = process.env.AIM_BROWSER ?? 'chromium';
const type = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', [
  '-B', 'tests/fixtures/ui_http.py', '--freshness', ...(mode === '--opening-only' ? [] : ['--live']),
]);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
const passage = '🌱 Keep the north platform clear.';
const viewport = width => ({ width, height: 940 });
let browser, activePage;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const label = `${width}-${colorScheme}`;
    if (cell && label !== cell) continue;
    const topic = `cover-ask-${label}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station transfer' }] });
    const commit = async request => {
      const result = await control(request);
      assert.equal(result.status, 'committed', JSON.stringify(result));
      return result.result;
    };
    const post = (key, body, extra = {}) => commit({
      method: 'agent_message', operation_id: `${topic}-${key}`, topic_id: topic, source: 'topic',
      join: true, body, sender: agent, addressees: [actor], intent: 'tell', ...extra,
    });
    const seed = async (key, title) => {
      const { message_id: id } = await post(key, title, {
        divergence_reason: 'Separate station transfer dossiers.',
      });
      const { message_id: reply } = await post(key + '-reply', 'The transfer has its own schedule.', {
        reply_to: id, reply_without_quote: 'Answer the whole fixture request.',
      });
      await commit({
        method: 'stack_act', kind: 'stack.birth', operation_id: `${topic}-${key}-birth`,
        sender: agent, message_id: id, args: {
          reply_id: reply, nature: 'Build', done_when: 'The transfer is recorded.', stands: passage,
        },
      });
      const cover = await commit({
        method: 'stack_act', kind: 'stack.cover', operation_id: `${topic}-${key}-cover`,
        sender: agent, message_id: id, args: { stands: passage },
      });
      return { id, revision: cover.cover_revision };
    };
    const first = await seed('first', 'Morning transfer');
    const second = await seed('second', 'Afternoon transfer');
    const context = await browser.newContext({ viewport: viewport(width), colorScheme, hasTouch: width === 390, reducedMotion: 'reduce' });
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      await context.addInitScript(() => {
        const locks = navigator.locks, request = locks.request.bind(locks);
        const ready = new Promise(resolve => { window.releaseCoverHold = resolve; });
        Object.defineProperty(navigator, 'locks', { value: locks });
        Object.defineProperty(locks, 'request', { value: (name, ...args) => {
          if (!String(name).startsWith('aim-next-recovery-writer:')) return request(name, ...args);
          window.coverRecoveryHeld = true;
          return ready.then(() => request(name, ...args));
        } });
      });
      const page = activePage = await context.newPage();
      page.setDefaultTimeout(10_000);
      const pageErrors = [], requests = [], sendFailures = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        const url = new URL(request.url());
        if (url.origin !== origin || !['/api/view', '/api/bootstrap', '/api/command'].includes(url.pathname)) return;
        const body = request.method() === 'POST' ? request.postDataJSON() : null;
        const args = JSON.stringify(body?.args ?? {}).replaceAll(first.id, '$first').replaceAll(second.id, '$second');
        requests.push([url.pathname, body?.name ?? body?.kind ?? '', args]);
      });
      page.on('response', async response => {
        if (!response.url().endsWith('/api/command')) return;
        const result = await response.json().catch(() => null);
        if (result?.error) sendFailures.push(result.error);
      });
      const area = id => page.locator(`#messages .reply-stack[data-stack="${id}"] > .dossier-cover`);
      const cover = area(first.id), field = cover.locator('.cover-ask-field'), other = area(second.id).locator('.cover-ask-field');
      const ask = cover.getByRole('button', { name: 'Ask', exact: true });
      const open = cover.getByRole('button', { name: 'Open in composer ↗', exact: true });
      const normal = page.locator(`#reply-${first.id}-writing-body`);
      const sentNotice = cover.locator('.cover-ask .cover-answer-status');
      const baseURL = origin + '/?topic=' + topic;
      const ready = async () => {
        await page.locator('body[data-ready=true]').waitFor();
        await page.waitForFunction(() => !document.querySelector('#messages').inert);
      };
      const enabled = locator => locator.evaluate(el => !el.disabled);
      await page.goto(baseURL);
      await field.waitFor();
      await page.waitForFunction(() => window.coverRecoveryHeld && document.querySelector('#messages').inert);
      if (mode !== '--opening-only') {
        assert.equal(await field.evaluate(el => el.tagName), 'TEXTAREA');
        assert.equal(await enabled(field), false, 'field stays inert while the journal waits');
        assert.equal(await field.evaluate(el => getComputedStyle(el).opacity), '0.55');
        await cover.screenshot({ path: `${out}/${label}-startup-held.png` });
      }
      await page.evaluate(() => releaseCoverHold());
      await ready();
      await page.waitForTimeout(1200);
      results.push({ label, opening: [...requests].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) });
      if (mode === '--opening-only') continue;
      if (mode === '--attachments' || mode === '--cover-geometry') {
        results.at(-1).emptyCoverHeight = (await cover.boundingBox()).height;
        results.at(-1).emptyFieldHeight = (await field.boundingBox()).height;
      }
      if (mode === '--cover-geometry') {
        await cover.screenshot({ path: out + '/' + label + '-empty.png' });
        results.at(-1).verified = true;
        continue;
      }
      if (mode === '--attachments') {
        await checkCoverAttachments({ page, context, cover, field, ask, open, normal, agent, actor, width,
          first, topic, origin, out, label, control, ready });
        assert.deepEqual(pageErrors, []);
        results.at(-1).verified = true;
        continue;
      }
      const firstSize = await field.boundingBox();
      if (width === 390) assert.equal(firstSize.height, 44);
      assert.equal(await open.isVisible(), false);
      assert.equal(await field.getAttribute('placeholder'), `Ask ${agent} about this…`);
      assert.equal(await field.getAttribute('aria-label'), `Ask ${agent} about this…`);
      await cover.screenshot({ path: `${out}/${label}-empty.png` });
      if (width === 1280) {
        for (const message of ['check the release copy', 'check the release title']) {
          await field.fill(message);
          await field.press('End');
          await field.press('Control+w');
          assert.equal(await field.inputValue(), 'check the release ', 'Control-W deletes the last word');
          await field.press('Control+u');
          assert.equal(await field.inputValue(), '', 'Control-U clears to the line start');
        }
        await field.fill('North\nSouth');
        await field.evaluate(node => node.setSelectionRange(2, 2));
        if (process.platform === 'darwin') {
          await field.press('Control+e');
          assert.equal(await field.evaluate(node => node.selectionStart), 5);
          await field.press('Control+a');
          assert.equal(await field.evaluate(node => node.selectionStart), 0);
        } else await field.press('Home');
        await field.press('Control+k');
        assert.equal(await field.inputValue(), '\nSouth', 'Control-K clears to the line end');
        await field.fill('North\nSouth');
        await field.evaluate(node => node.setSelectionRange(0, 0));
        await field.press('Alt+ArrowDown');
        assert.equal(await field.inputValue(), 'South\nNorth');
        await field.press('Alt+ArrowUp');
        assert.equal(await field.inputValue(), 'North\nSouth');
        const mentionDraft = 'Could @' + agent.slice(0, 3);
        await field.fill(mentionDraft);
        const mention = cover.locator('.mention-pick [data-actor-id="' + agent + '"]');
        await mention.waitFor();
        await field.press('Escape');
        await mention.waitFor({ state: 'hidden' });
        assert.equal(await field.inputValue(), mentionDraft, 'Escape dismisses the picker and keeps the draft');
        await field.fill('');
      }
      const words = 'Confirm the transfer.\nCheck north access.\nCheck evening access.';
      const countBeforeTyping = requests.filter(row => ['source', 'editor_state'].includes(row[1])).length;
      const [line, ...rest] = words.split('\n');
      await field.fill(line);
      await field.press('End');
      for (const nextLine of rest) {
        await field.press('Enter');
        await field.pressSequentially(nextLine);
      }
      assert.equal(await field.inputValue(), words, 'plain Enter writes an additional line');
      await open.waitFor();
      assert.equal(await other.inputValue(), '', 'a separate cover starts with its own draft');
      assert.equal((await field.boundingBox()).height, firstSize.height + 36);
      await cover.screenshot({ path: `${out}/${label}-writing.png` });
      const askTop = (await ask.boundingBox()).y - (await field.boundingBox()).y;
      const lines = Array.from({ length: 8 }, (_, i) => 'Check point ' + (i + 1));
      await field.fill(lines.slice(0, 6).join('\n'));
      const sixHeight = (await field.boundingBox()).height;
      assert.equal(sixHeight, firstSize.height + 90);
      await cover.screenshot({ path: `${out}/${label}-six-lines.png` });
      await field.fill(lines.join('\n'));
      assert.equal((await field.boundingBox()).height, sixHeight, 'height is capped at six lines');
      assert.equal((await ask.boundingBox()).y - (await field.boundingBox()).y, askTop, 'Ask stays at the top of the field');
      assert.ok(await field.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; }), 'the field itself scrolls');
      await cover.screenshot({ path: `${out}/${label}-overflow.png` });
      await field.fill(words);
      assert.equal(requests.filter(row => ['source', 'editor_state'].includes(row[1])).length, countBeforeTyping);
      const savedAsk = (onPage, id, words) => onPage.waitForFunction(({ id, words }) => new Promise(resolve => {
        const request = indexedDB.open('aim-next-pending', 2);
        request.onsuccess = () => {
          const db = request.result;
          const rows = db.transaction('editors').objectStore('editors').getAll();
          rows.onsuccess = () => {
            resolve(rows.result.some(row => row.active === 1 && row.snapshot?.context.sourceRef.kind === 'cover' &&
              row.snapshot.context.sourceRef.id === id && row.snapshot.draft.body === words));
            db.close();
          };
        };
      }), { id, words });
      await savedAsk(page, first.id, words);
      await page.reload();
      await field.waitFor();
      assert.equal(await enabled(field), false, 'reload holds writing while recovery is gated');
      await page.evaluate(() => releaseCoverHold());
      await ready();
      await page.waitForFunction(([id, body]) => document.querySelector(`.reply-stack[data-stack="${id}"] .cover-ask-field`).value === body, [first.id, words]);
      assert.equal(await other.inputValue(), '');
      assert.equal(await normal.isVisible(), false);
      const expectedQuote = {
        source: { kind: 'cover', id: first.id, revision: first.revision, part: 'stands' },
        start: 0, end: Array.from(passage).length, excerpt: passage, section: 'Where it stands',
      };
      for (const [i, body] of [words, 'Can we use the west gate?'].entries()) {
        await field.fill(body);
        if (i === 0) await field.press('Meta+Enter');
        else if (width === 390) await ask.tap(); else await ask.click();
        let sent = [], lastRecord;
        for (let attempt = 0; attempt < 40 && !sent.length; attempt++) {
          const record = await control({ method: 'agent_view', actor, name: 'topic_messages',
            args: { topic_id: topic, limit: 20, direction: 'before' } });
          lastRecord = record.items.map(row => [row.id, row.body]);
          sent = record.items.filter(row => row.body?.includes(body));
          if (!sent.length) await pause(100);
        }
        assert.equal(sent.length, 1, JSON.stringify({ lastRecord, sendFailures, notice: await sentNotice.textContent() }));
        assert.equal(sent[0].body, `> ${passage}\n\n${body}`);
        assert.equal(sent[0].reply_to, first.id);
        const source = await control({ method: 'agent_view', actor, name: 'source',
          args: { source_ref: { kind: 'message', id: sent[0].id } } });
        assert.deepEqual(source.quotes, [expectedQuote]);
        assert.equal(source.intent, 'ask');
        assert.deepEqual(source.addressees, [agent]);
        await cover.locator('..').locator(`.message-card[data-id="${sent[0].id}"]`).waitFor();
        assert.equal(await normal.isVisible(), false);
        assert.equal(await field.inputValue(), '');
        assert.equal(await sentNotice.textContent(), '');
      }
      await field.fill('Start a reply in the composer');
      await open.click();
      await normal.waitFor();
      await normal.fill('An unrelated reply');
      await field.fill('A separate cover Ask');
      await open.click();
      await sentNotice.filter({ hasText: 'There is a reply already' }).waitFor();
      assert.equal(await normal.inputValue(), 'An unrelated reply');
      assert.equal(await field.inputValue(), 'A separate cover Ask');
      await page.locator(`#reply-${first.id}-send`).click();
      await normal.waitFor({ state: 'hidden' });
      await open.click();
      await page.waitForFunction(([id, words]) => document.querySelector(`#reply-${id}-writing-body`)?.value === words,
        [first.id, `> ${passage}\n\nA separate cover Ask`]);
      await normal.waitFor();
      assert.equal(await normal.inputValue(), `> ${passage}\n\nA separate cover Ask`);
      assert.equal(await field.inputValue(), '');
      await page.locator(`#reply-${first.id}-plus-button`).click();
      await page.getByRole('button', { name: 'Add file', exact: true }).and(page.locator(`#reply-${first.id}-choose-image`)).waitFor();
      await page.locator(`#reply-${first.id}-plus-done`).click();
      assert.match(await page.locator(`#reply-${first.id}-who-chip`).textContent(), new RegExp(agent));
      assert.equal(await page.locator(`#reply-${first.id}-recipient-open`).isEnabled(), true);
      const otherWords = 'Draft from a closed tab';
      await other.fill(otherWords);
      await savedAsk(page, second.id, otherWords);
      await page.close();
      const reopened = activePage = await context.newPage();
      reopened.on('pageerror', error => pageErrors.push(error.message));
      await reopened.goto(baseURL);
      await reopened.locator('.cover-ask-field').first().waitFor();
      await reopened.evaluate(() => releaseCoverHold());
      const recovered = reopened.locator(`.reply-stack[data-stack="${second.id}"] .cover-ask-field`);
      await reopened.waitForFunction(([id, expected]) =>
        document.querySelector(`.reply-stack[data-stack="${id}"] .cover-ask-field`).value === expected, [second.id, otherWords]);
      const restoredComposer = reopened.locator(`#reply-${first.id}-writing-body`);
      await restoredComposer.waitFor();
      assert.equal(await restoredComposer.inputValue(), `> ${passage}\n\nA separate cover Ask`);
      assert.equal(await recovered.inputValue(), otherWords);
      if (colorScheme === 'light') {
        const alternate = await context.newPage();
        await alternate.goto(baseURL);
        await alternate.locator('.cover-ask-field').first().waitFor();
        await alternate.evaluate(() => releaseCoverHold());
        const alternateField = alternate.locator(`.reply-stack[data-stack="${second.id}"] .cover-ask-field`);
        const alternateWords = 'Another saved Ask from this device';
        await alternateField.fill(alternateWords);
        await savedAsk(alternate, second.id, alternateWords);
        await reopened.close();
        await alternate.close();

        const chooser = activePage = await context.newPage();
        chooser.on('pageerror', error => pageErrors.push(error.message));
        await chooser.goto(baseURL);
        const secondCover = chooser.locator(`.reply-stack[data-stack="${second.id}"] > .dossier-cover`);
        await secondCover.waitFor();
        await chooser.evaluate(() => releaseCoverHold());
        const check = secondCover.getByRole('button', { name: 'Check recovery', exact: true });
        await check.waitFor();
        const chooserField = secondCover.locator('.cover-ask-field');
        assert.equal(await chooserField.inputValue(), '');
        await secondCover.screenshot({ path: `${out}/${label}-check-recovery.png` });
        await check.click();
        const dialog = chooser.getByRole('dialog', { name: 'Saved writing and recovery' });
        await dialog.getByText(otherWords, { exact: true }).waitFor();
        await dialog.getByText(alternateWords, { exact: true }).waitFor();
        for (const words of [otherWords, alternateWords]) {
          const saved = dialog.locator('section').filter({ hasText: words });
          assert.match(await saved.locator('h3').textContent(), /^From a closed tab · /);
          assert.ok(await saved.locator('time').getAttribute('datetime'));
          assert.doesNotMatch(await saved.textContent(), /Writer |[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i);
        }
        await dialog.screenshot({ path: `${out}/${label}-recovery-review.png` });
        const choice = dialog.locator('section').filter({ hasText: alternateWords });
        await choice.getByRole('button', { name: 'Recover this version', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(await chooserField.inputValue(), alternateWords);
        await check.waitFor();
        await check.click();
        await dialog.getByText(otherWords, { exact: true }).waitFor();
        assert.equal(await dialog.getByRole('button', { name: 'Recover this version' }).isDisabled(), true);
        await chooser.locator('#review-close').click();
        await chooserField.fill('');
        await savedAsk(chooser, second.id, '');
        await check.click();
        await dialog.getByText(otherWords, { exact: true }).waitFor();
        const newOwner = await context.newPage();
        await newOwner.goto(baseURL);
        await newOwner.locator('.cover-ask-field').first().waitFor();
        await newOwner.evaluate(() => releaseCoverHold());
        await newOwner.waitForFunction(([id, expected]) =>
          document.querySelector(`.reply-stack[data-stack="${id}"] .cover-ask-field`).value === expected, [second.id, otherWords]);
        await dialog.getByRole('button', { name: 'Recover this version' }).click();
        await dialog.locator('#review-status').filter({ hasText: 'recovery version changed' }).waitFor();
        await savedAsk(chooser, second.id, '');
        await newOwner.close();
        await chooser.reload();
        await secondCover.waitFor();
        await chooser.evaluate(() => releaseCoverHold());
        await check.waitFor();
        assert.equal(await chooserField.inputValue(), '', 'a stale recovery keeps the deliberate clear through reload');
        await check.click();
        await dialog.getByRole('button', { name: 'Recover this version' }).click();
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(await chooserField.inputValue(), otherWords);
      }
      assert.deepEqual(pageErrors, []);
      results.at(-1).verified = true;
    } catch (error) {
      await activePage?.screenshot({ path: `${out}/failure.png` }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      activePage = null;
    }
  }
} catch (error) {
  results.push({ error: error.stack });
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(`${out}/results.json`, JSON.stringify({ engine, results, fixtureExit: ended, fixtureErrors: errors() }, null, 2));
}

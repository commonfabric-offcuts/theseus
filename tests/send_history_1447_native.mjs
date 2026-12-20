import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine, mode = 'candidate', only] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const candidate = mode === 'candidate';
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
const firstWords = 'Confirm the south platform.';
const longWords = 'Check the north platform and share the latest transfer schedule before tomorrow morning.\nKeep the platforms clear.';
const draft = 'An unsent draft.\nKeep its second line.';
const prefix = 'theseus-send-history:';

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const pencilWords = '@' + agent + ' ' + longWords;
  const conversation = await control({ method: 'coordinator', coordinator: agent, operation_id: 'history-coordinator' });
  assert.ok(conversation.topic_id);
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const label = width + '-' + look;
    if (only && only !== label) continue;
    const phone = width === 390, topic = 'recall-' + label, otherTopic = 'elsewhere-' + label;
    const context = await browser.newContext({ viewport: { width, height: 940 },
      colorScheme: look === 'paper' ? 'light' : 'dark', hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    const row = { label, phase: 'fixture' };
    results.push(row);
    try {
      await context.addInitScript(({ look, prefix }) => {
        localStorage.setItem('theseus-look', look);
        const getItem = Storage.prototype.getItem;
        window.historyReads = 0;
        Storage.prototype.getItem = function (key) {
          if (String(key).startsWith(prefix)) window.historyReads++;
          return getItem.call(this, key);
        };
      }, { look, prefix });
      await control({ method: 'navigation_topics', topics: [
        { id: topic, title: 'Station transfer', participants: [agent] }, { id: otherTopic, title: 'Another station' },
      ] });
      const commit = async words => {
        const result = await control(words);
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result;
      };
      const post = (key, words) => commit({ method: 'agent_message', topic_id: topic,
        operation_id: topic + '-' + key, source: 'topic', sender: agent, addressees: [actor], intent: 'tell', join: true, ...words });
      const seed = async (key, title) => {
        const { message_id: id } = await post(key, { body: title, divergence_reason: 'Separate station dossiers.' });
        const reply = await post(key + '-reply', { reply_to: id, body: 'The transfer has its own schedule.',
          reply_without_quote: 'Answer the fixture request.' });
        await commit({ method: 'stack_act', kind: 'stack.birth', sender: agent, operation_id: topic + '-' + key + '-cover',
          message_id: id, args: { reply_id: reply.message_id, nature: 'Build', done_when: 'A transfer is recorded.',
            stands: 'Keep the platforms clear.' } });
        await commit({ method: 'stack_act', kind: 'stack.cover', sender: agent, operation_id: topic + '-' + key + '-stands',
          message_id: id, args: { stands: 'Keep the platforms clear.' } });
        return id;
      };
      const first = await seed('first', 'Morning transfer'), second = await seed('second', 'Afternoon transfer');
      const href = id => origin + '/?topic=' + id;
      const open = async (id, target = page) => {
        await target.goto(href(id));
        await target.locator('body[data-ready=true]').waitFor();
        await target.waitForFunction(() => !document.querySelector('#messages')?.inert);
        assert.equal(await target.locator('html').getAttribute('data-look'), look);
      };
      const press = locator => phone ? locator.tap() : locator.click();
      const start = field => field.evaluate(node => node.setSelectionRange(0, 0));
      const words = async (field, body) => assert.equal(await field.inputValue(), body);
      const reads = () => page.evaluate(() => window.historyReads);
      const sends = [];
      page.on('request', request => {
        if (!request.url().endsWith('/api/command')) return;
        if (['message.post', 'message.send'].includes(request.postDataJSON().kind)) sends.push(request);
      });
      const send = async (body, act, replyTo = null, destination = topic) => {
        await act();
        for (let attempt = 0; attempt < 40; attempt++) {
          const record = await control({ method: 'agent_view', actor, name: 'topic_messages',
            args: { topic_id: destination, limit: 20, direction: 'before' } });
          const message = record.items.find(item => (item.author ?? item.author_id) === actor &&
            (replyTo ? item.reply_to === replyTo && item.body.endsWith('\n\n' + body) : item.body === body));
          if (message) return message.id;
          await pause(125);
        }
        throw Error('Core did not record the expected writing.');
      };
      const recallChip = scope => scope.getByRole('button', { name: 'Recall last sent message' });
      const showChip = async (scope, field, expected, shot) => {
        await field.evaluate(node => node.blur());
        await press(field);
        const chip = recallChip(scope);
        if (candidate) {
          await chip.waitFor();
          assert.equal(await chip.textContent(), '↑ ' + expected);
          assert.equal(await chip.getAttribute('title'), null);
          assert.equal(await chip.getAttribute('tabindex'), '-1');
          const box = await chip.boundingBox();
          assert.ok(box.height >= 44 && box.x >= 0 && box.x + box.width <= width + 1, JSON.stringify(box));
          const fieldBox = await field.evaluate(node => node.parentElement.getBoundingClientRect().toJSON());
          assert.ok(box.y >= fieldBox.top - 1 && box.y + box.height <= fieldBox.bottom + 1,
            JSON.stringify({ chip: box, container: fieldBox }));
          for (const selector of ['#inline-send', '#inline-taller-field']) {
            const action = scope.locator(selector);
            const button = await action.count() ? await action.boundingBox() : null;
            if (button) assert.ok(box.y + box.height <= button.y + 1 || button.y + button.height <= box.y + 1 ||
              box.x + box.width <= button.x + 1 || button.x + button.width <= box.x + 1,
              JSON.stringify({ chip: box, button }));
          }
        } else assert.equal(await chip.count(), 0);
        await page.screenshot({ path: out + '/' + label + '-' + shot + '.png' });
        if (!candidate) return;
        const count = sends.length;
        await chip.tap();
        await words(field, expected);
        assert.equal(await chip.isVisible(), false);
        assert.equal(await field.evaluate(node => node === document.activeElement), true);
        assert.equal(sends.length, count);
      };
      const reset = async field => { await field.fill(''); await field.evaluate(node => node.blur()); };

      row.phase = 'cover sends';
      await open(topic);
      const area = id => page.locator(`#messages .reply-stack[data-stack="${id}"] > .dossier-cover`);
      const cover = area(first), field = cover.locator('.cover-ask-field'), other = area(second).locator('.cover-ask-field');
      const ask = cover.getByRole('button', { name: 'Ask', exact: true });
      const shows = id => page.locator(`#messages .message-card[data-id="${id}"]`).waitFor();
      await field.waitFor();
      await page.waitForFunction(() => document.querySelector('.cover-ask-field:enabled'));
      const initial = await field.boundingBox();
      await press(field);
      const priorReads = await reads();
      await field.fill(firstWords);
      assert.equal(await reads(), priorReads, 'typing does not load history');
      await shows(await send(firstWords, () => press(ask), first));
      await field.fill(longWords);
      await shows(await send(longWords, () => press(ask), first));
      await words(field, '');

      row.phase = 'cover recall';
      if (phone) {
        await showChip(cover, field, longWords, 'cover-chip');
        if (candidate) {
          assert.equal(await ask.isEnabled(), true);
          assert.ok((await field.boundingBox()).height > initial.height);
        }
      } else {
        await field.press('ArrowUp');
        await words(field, candidate ? longWords : '');
        await cover.screenshot({ path: out + '/' + label + '-cover-recalled.png' });
        if (candidate) {
          assert.equal(await ask.isEnabled(), true);
          await field.press('ArrowUp');
          await words(field, firstWords);
          await field.press('ArrowDown');
          await words(field, longWords);
          await field.press('Escape');
          await words(field, '');
          assert.equal(await field.evaluate(node => node === document.activeElement), true);
          assert.equal(await field.evaluate(node => node.selectionStart), 0);
          await field.press('ArrowUp');
          await field.press('ArrowRight');
          await field.press('ArrowDown');
          await words(field, longWords);
          await field.fill(draft);
          await start(field);
          await field.press('Alt+ArrowDown');
          await words(field, 'Keep its second line.\nAn unsent draft.');
          await field.press('Alt+ArrowUp');
          await words(field, draft);
          await field.evaluate(node => node.setSelectionRange(4, 4));
          await field.press('ArrowUp');
          await words(field, draft);
          const mentionDraft = 'Could @' + agent.slice(0, 3);
          await field.fill(mentionDraft);
          await cover.locator('.mention-pick [data-actor-id="' + agent + '"]').waitFor();
          const before = await reads();
          await field.press('ArrowUp');
          await words(field, mentionDraft);
          assert.ok(await field.getAttribute('aria-activedescendant'));
          assert.equal(await reads(), before, 'mention picker owns Up');
          await field.press('Escape');
        }
      }
      await reset(field);
      await press(other);
      await other.press('ArrowUp');
      await words(other, '');
      assert.equal(await recallChip(area(second)).isVisible(), false, 'another cover has separate history');

      row.phase = 'pencil sends';
      const sheet = page.locator('#new-message-sheet'), pencil = sheet.locator('#inline-writing-body');
      const openPencil = async (target = page) => {
        const sheet = target.locator('#new-message-sheet[open]');
        const newMessage = target.locator('#new-message');
        if (await newMessage.isVisible()) await press(newMessage);
        else {
          await press(target.locator('#open-dossiers-count'));
          await press(target.locator('#open-dossiers-popup').getByRole('button', { name: 'New dossier', exact: true }));
        }
        const dossier = sheet.locator('#inline-kind-message');
        await dossier.waitFor();
        if (await dossier.getAttribute('aria-selected') !== 'true') await press(dossier);
        const writing = sheet.locator('#inline-writing-body');
        await writing.waitFor();
        return { sheet, writing };
      };
      const closePencil = () => press(sheet.locator('#new-message-close'));
      const emptyPencil = () => sheet.locator('#inline-send').isDisabled();
      await openPencil();
      await pencil.fill(pencilWords);
      const pencilSend = await send(pencilWords, () => pencil.press('Meta+Enter'));
      await shows(pencilSend);
      const source = await control({ method: 'agent_view', actor, name: 'source',
        args: { source_ref: { kind: 'message', id: pencilSend } } });
      assert.deepEqual(source.addressees, [agent], 'the Dossier send named its recipient');
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
      await openPencil();
      await words(pencil, '');
      assert.equal(await emptyPencil(), true);
      row.phase = 'pencil recall';
      const initialPencil = await pencil.boundingBox();
      if (phone) await showChip(sheet, pencil, pencilWords, 'pencil-chip');
      else {
        await pencil.press('ArrowUp');
        await words(pencil, candidate ? pencilWords : '');
        await page.screenshot({ path: out + '/' + label + '-pencil-recalled.png' });
      }
      if (candidate) {
        assert.equal(await emptyPencil(), false);
        assert.ok((await pencil.boundingBox()).height > initialPencil.height);
        if (!phone) {
          await pencil.press('Escape');
          await words(pencil, '');
          assert.equal(await sheet.evaluate(node => node.open), true);
        }
      }
      if (!phone) {
        row.phase = 'pencil draft after repeated Up and blur';
        await pencil.fill(draft);
        await pencil.evaluate(node => node.setSelectionRange(node.value.length, node.value.length));
        const atStart = () => pencil.evaluate(node => node.selectionStart === 0 && node.selectionEnd === 0);
        try {
          await page.keyboard.down('ArrowUp');
          for (let repeat = 0; repeat < 6 && !(await atStart()); repeat++) await page.keyboard.down('ArrowUp');
          assert.equal(await atStart(), true, 'native Up reached the start of the multiline draft');
        } finally { await page.keyboard.up('ArrowUp'); }
        await pencil.press('ArrowUp');
        await pencil.press('ArrowUp');
        await pencil.evaluate(node => node.blur());
        await sheet.screenshot({ path: out + '/' + label + '-pencil-draft-after-up.png' });
        await words(pencil, draft);
      }
      await reset(pencil);
      const note = sheet.locator('#inline-kind-note-card');
      assert.equal(await note.isEnabled(), true);
      await press(note);
      await pencil.press('ArrowUp');
      await words(pencil, '');
      assert.equal(await recallChip(sheet).isVisible(), false, 'another kind has separate history');
      await closePencil();
      const otherPage = await context.newPage();
      otherPage.on('pageerror', error => faults.push(error.message));
      await open(otherTopic, otherPage);
      const otherPencil = await openPencil(otherPage);
      await otherPencil.writing.press('ArrowUp');
      await words(otherPencil.writing, '');
      assert.equal(await recallChip(otherPencil.sheet).isVisible(), false, 'another topic has separate history');
      if (look === 'black') {
        row.phase = 'empty Whisper offer and private recall';
        await page.bringToFront();
        const pill = page.locator(`.topic-header-roster button[data-topic-agent="${agent}"]:not(.topic-header-measure *)`);
        const visiblePill = pill.filter({ visible: true });
        const menu = page.getByRole('menu', { name: 'People pill actions' });
        const openWhisper = async () => {
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          const edge = page.locator('.topic-header-pin-edge');
          if (await edge.evaluate(node => node.getBoundingClientRect().top < 0))
            await press(page.locator('.topic-header-compact'));
          await page.locator('.topic-header-roster').waitFor();
          if (!await visiblePill.count()) await press(page.locator('.topic-header-more'));
          await visiblePill.press('Shift+F10');
          await press(menu.getByRole('menuitem', { name: /^Whisper .+…$/u }));
          await sheet.locator('#inline-who-chip').filter({ hasText: /^Whisper to / }).waitFor();
          await sheet.locator('#inline-writing-body:focus').waitFor();
        };
        const privateWords = 'A private note about the station log.';
        await openWhisper();
        await pencil.fill(privateWords);
        await pencil.press('Meta+Enter');
        const whispered = page.locator('#messages .message-card.whisper').filter({ hasText: privateWords })
          .filter({ hasText: /whisper to fixture-notebook-agent/u });
        await whispered.waitFor();
        const privateSource = await control({ method: 'agent_view', actor, name: 'source',
          args: { source_ref: { kind: 'message', id: await whispered.getAttribute('data-id') } } });
        assert.equal(privateSource.private_to, agent);
        await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
        await openWhisper();
        await words(pencil, '');
        if (phone) {
          const chip = recallChip(sheet);
          if (candidate) {
            await page.screenshot({ path: out + '/' + label + '-whisper-chip.png' });
            assert.equal(await chip.isVisible(), true, 'the empty Whisper offer shows a chip without refocusing');
            assert.equal(await chip.textContent(), '↑ ' + privateWords);
            const count = sends.length;
            await chip.tap();
            await words(pencil, privateWords);
            assert.equal(await pencil.evaluate(node => node === document.activeElement), true);
            assert.equal(sends.length, count);
          } else assert.equal(await chip.isVisible(), false);
        } else {
          await pencil.press('ArrowUp');
          await words(pencil, candidate ? privateWords : '');
          if (candidate) {
            await pencil.press('ArrowUp');
            await words(pencil, privateWords);
            await pencil.press('Escape');
            await words(pencil, '');
            assert.equal(await sheet.evaluate(node => node.open), true);
            await sheet.locator('#inline-who-chip').filter({ hasText: /^Whisper to / }).waitFor();
          }
        }
        await reset(pencil);
        await closePencil();
        if (phone) {
          await openPencil();
          await showChip(sheet, pencil, pencilWords, 'public-chip-after-whisper');
          await reset(pencil);
          await closePencil();
        }
      }
      if (phone && look === 'paper') {
        row.phase = 'phone Conversation recall after a held destination read';
        await page.bringToFront();
        await openPencil();
        const conversationTab = sheet.getByRole('tab', { name: 'Conversation', exact: true });
        await press(conversationTab);
        const conversationWords = 'Can we confirm the platform timetable in Conversation?';
        await pencil.fill(conversationWords);
        await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
        await send(conversationWords, () => pencil.press('Meta+Enter'), null, conversation.topic_id);
        if (candidate) {
          await page.waitForFunction(({ prefix, topic, body }) => Object.keys(localStorage).some(key =>
            key.startsWith(prefix) && JSON.parse(key.slice(prefix.length))[3][1] === topic &&
              JSON.parse(localStorage.getItem(key))?.[0] === body),
          { prefix, topic: conversation.topic_id, body: conversationWords });
        }
        const reopened = await context.newPage();
        reopened.setDefaultTimeout(10_000);
        reopened.on('pageerror', error => faults.push(error.message));
        let postCount = 0;
        reopened.on('request', request => {
          if (request.url().endsWith('/api/command') &&
              ['message.post', 'message.send'].includes(request.postDataJSON()?.kind)) postCount++;
        });
        const reopenReads = () => reopened.evaluate(() => window.historyReads);
        await open(topic, reopened);
        let release;
        const held = new Promise(resolve => { release = resolve; });
        await reopened.route('**/api/view', async route => {
          if (route.request().postDataJSON()?.name !== 'conversation') return route.continue();
          const response = await route.fetch();
          await held;
          return route.fulfill({ response });
        });
        try {
          const { sheet: reopenedSheet, writing } = await openPencil(reopened);
          await press(reopenedSheet.getByRole('tab', { name: 'Conversation', exact: true }));
          await reopenedSheet.getByText('Reading Conversation…', { exact: true }).waitFor();
          await press(writing);
          await words(writing, '');
          const chip = recallChip(reopenedSheet);
          assert.equal(await chip.isVisible(), false, 'there is no source-topic suggestion while the destination is unknown');
          const prior = await reopenReads();
          release();
          await reopenedSheet.getByText('Reading Conversation…', { exact: true }).waitFor({ state: 'hidden' });
          assert.equal(await writing.evaluate(node => node === document.activeElement), true);
          if (candidate) {
            await reopened.screenshot({ path: out + '/' + label + '-conversation-chip.png' });
            assert.equal(await chip.isVisible(), true, 'the destination resolved while the same field stayed focused');
            assert.equal(await chip.textContent(), '↑ ' + conversationWords);
            assert.equal(await reopenReads(), prior + 1, 'read the resolved key once without refocusing');
            await chip.tap();
            await words(writing, conversationWords);
            assert.equal(await writing.evaluate(node => node === document.activeElement), true);
            assert.equal(postCount, 0);
            const after = await reopenReads();
            await writing.fill('Editing the recalled words.');
            await writing.fill('');
            assert.equal(await reopenReads(), after, 'ordinary edits and clearing do not reread storage');
          } else assert.equal(await chip.isVisible(), false);
        } finally { release(); }
      }
      if (!phone && look === 'black') {
        row.phase = 'cross-post recall by destination';
        await page.bringToFront();
        await openPencil();
        await pencil.fill('Post to #Another');
        const destination = sheet.getByRole('listbox', { name: 'Topics and outcomes' })
          .getByRole('option', { name: /Another station/ });
        await destination.click();
        await sheet.locator('#inline-post-destination').waitFor();
        const moved = 'A dossier carried to the other station.';
        await pencil.fill(moved);
        await send(moved, () => pencil.press('Meta+Enter'), null, otherTopic);
        if (candidate) await otherPage.waitForFunction(({ prefix, moved }) => Object.keys(localStorage)
          .some(key => key.startsWith(prefix) && JSON.parse(localStorage.getItem(key))?.[0] === moved), { prefix, moved });
        await otherPage.bringToFront();
        await otherPencil.writing.press('ArrowUp');
        await words(otherPencil.writing, candidate ? moved : '');
        const sourcePage = await context.newPage();
        sourcePage.on('pageerror', error => faults.push(error.message));
        await open(topic, sourcePage);
        const sourcePencil = await openPencil(sourcePage);
        await sourcePencil.writing.press('ArrowUp');
        await words(sourcePencil.writing, candidate ? pencilWords : '');
      }
      assert.deepEqual(faults, []);
      row.passed = true;
    } catch (error) {
      row.error = error.stack;
      row.faults = faults;
      row.notices = await page.locator('.cover-answer-status, #inline-notice').allTextContents().catch(() => []);
      await page.screenshot({ path: out + '/' + label + '-failure.png' }).catch(() => {});
    } finally { await context.close(); }
  }
  assert.ok(results.length && results.every(row => row.passed),
    results.filter(row => !row.passed).map(row => row.label + ' · ' + row.phase + '\n' + row.error).join('\n'));
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(out + '/report.json', JSON.stringify({ engine, mode, results, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}

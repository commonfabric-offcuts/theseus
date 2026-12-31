import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, chrome, driver] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(driver + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', output + '/teardown.jsonl']);
const { control, exit } = fixtureControl(fixture);
const cases = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const conversation = await control({ method: 'coordinator', operation_id: '111-coordinator', coordinator: agent });
  browser = await chromium.launch({ executablePath: chrome });
  for (const width of [390, 1280]) {
    const phone = width === 390;
    const a = 'sketches-' + width, b = 'reviews-' + width, archived = 'old-notes-' + width;
    const race = 'run-of-show-' + width, recovery = 'recovery-' + width;
    const titleA = 'Workshop sketches', titleB = 'Friday reviews', titleArchived = 'Previous workshop';
    await control({ method: 'navigation_topics', topics: [{ id: a, title: titleA }, { id: b, title: titleB },
      { id: archived, title: titleArchived }, { id: race, title: 'Run of show' }, { id: recovery, title: 'Venue notes' }] });
    const seed = async (topic, body) => {
      const receipt = await control({ method: 'agent_message', operation_id: 'source-' + topic, topic_id: topic,
        join: true, sender: agent, whole_topic: true, body,
        post_args: { divergence_reason: 'Independent reply destination fixture' } });
      assert.equal(receipt.status, 'committed');
      return receipt.result.message_id;
    };
    const sourceA = 'Can we make the workshop welcome desk easier to find?';
    const sourceB = 'Do the handouts cover the new afternoon session?';
    const sourceArchived = 'Which room did we use for last month’s welcome desk?';
    const aMessage = await seed(a, sourceA), bMessage = await seed(b, sourceB);
    const archivedMessage = await seed(archived, sourceArchived), raceMessage = await seed(race, 'The first talk starts at nine.');
    const recoveryMessage = await seed(recovery, 'Which entrance can we use?');
    const archive = async topic => assert.equal((await control({ method: 'topic_state', operation_id: 'archive-' + topic,
      topic_id: topic, args: { archived: true } })).status, 'committed');
    await archive(archived);
    const list = async topic => (await control({ method: 'agent_view', actor, name: 'topic_messages',
      args: { topic_id: topic, limit: 30 } })).items;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, colorScheme: 'light', reducedMotion: 'reduce' });
    const page = await context.newPage();
    const sends = [], preparations = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let raceReply, originalPreparation, originalRefusal;
    await page.route('**/api/command', async route => {
      const envelope = route.request().postDataJSON();
      if (envelope.kind === 'submission.prepare') {
        preparations.push(envelope);
        if (envelope.target.topic_id === recovery && !originalPreparation) {
          originalPreparation = envelope;
          const saved = await control({ method: 'private_writing', kind: 'reply', message_id: recoveryMessage,
            topic_id: recovery, operation_id: 'other-writer-' + recovery, body: 'Another device saved a draft.' });
          assert.equal(saved.status, 'committed');
          const response = await route.fetch();
          originalRefusal = await response.json();
          return route.fulfill({ response });
        }
      }
      if (envelope.kind !== 'message.send') return route.continue();
      sends.push(envelope);
      if (envelope.target.topic_id !== race) return route.continue();
      await archive(race);
      const response = await route.fetch();
      raceReply = await response.json();
      return route.fulfill({ response });
    });
    page.setDefaultTimeout(10000);
    const press = target => phone ? target.tap() : target.click();
    const field = page.locator('#writing-body'), label = page.locator('#reply-target');
    const confirmation = page.locator('#reply-target-confirm');
    const send = page.locator('#send-reply'), cancel = confirmation.getByRole('button', { name: 'Cancel' });
    const confirm = confirmation.getByRole('button', { name: 'Send reply' });
    const open = async (id, message) => {
      await page.goto(origin + '/?topic=' + id + '&message=' + message);
      await field.waitFor({ state: 'visible' });
      await label.waitFor({ state: 'visible' });
    };
    const contains = async (target, words) => assert.ok((await target.innerText()).includes(words), await target.innerText());
    const written = async (topic, words, parent) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const message = (await list(topic)).find(item => item.body === words);
        if (message) {
          if (parent) assert.equal(message.reply_to, parent);
          return message;
        }
        await new Promise(resolve => setTimeout(resolve, 80));
      }
      assert.fail('No matching reply in ' + topic);
    };
    const shot = name => page.screenshot({ path: output + '/' + width + '-' + name + '.png' });
    try {
      await open(a, aMessage);
      await contains(label, titleA);
      await contains(label, sourceA);
      const kept = 'Please keep this draft with the sketches.';
      await field.fill(kept);
      await shot('target');
      await press(page.locator('#reader-close'));
      await page.locator('#reader:not([open])').waitFor({ state: 'attached' });
      const cardLabel = page.locator('#messages .message-card[data-id="' + aMessage + '"] .reply-target');
      await cardLabel.waitFor();
      await contains(cardLabel, titleA);
      await contains(cardLabel, sourceA);
      await shot('card');
      if (phone) {
        const rail = page.locator('#rail-open');
        if (await rail.isVisible()) await press(rail);
      }
      const otherTopic = page.locator('#outline a[data-topic-id="' + b + '"]').first();
      if (!(await otherTopic.isVisible())) await press(page.getByRole('button', { name: 'Open topics in Isolated wiring' }));
      await press(otherTopic);
      await page.waitForURL(url => url.searchParams.get('topic') === b);
      await page.goto(origin + '/?topic=' + b + '&message=' + bMessage);
      await field.waitFor();
      await contains(label, titleB);
      const wordsB = 'The new handout covers the afternoon session.';
      await field.fill(wordsB);
      await press(send);
      await written(b, wordsB, bMessage);
      assert.ok(!(await list(a)).some(row => row.body === kept || row.body === wordsB));

      await open(a, aMessage);
      assert.equal(await field.inputValue(), kept);
      await press(field);
      await press(page.locator('#who-chip'));
      await press(page.locator('#reply-destination [data-destination="' + conversation.topic_id + '"]'));
      await page.waitForFunction(value => document.querySelector('#reply-destination [data-destination="' + value + '"]')?.getAttribute('aria-pressed') === 'true', conversation.topic_id);
      await contains(label, 'conversation');
      const cross = phone ? 'I’ll share the welcome desk plan with everyone.' : 'I’ll share the welcome desk sketch with everyone.';
      await field.fill(cross);
      const beforeCross = sends.length;
      await press(send);
      await confirmation.waitFor();
      await contains(confirmation, 'Send to a different topic?');
      await contains(confirmation, titleA);
      await contains(confirmation, sourceA);
      assert.equal(await cancel.evaluate(button => button.ownerDocument.activeElement === button), true);
      const bounds = await confirmation.boundingBox();
      assert.ok(bounds.x > 0 && bounds.x + bounds.width < width && bounds.height < 400);
      await shot('different');
      await press(cancel);
      await confirmation.waitFor({ state: 'hidden' });
      assert.equal(sends.length, beforeCross);
      assert.equal(await field.inputValue(), cross);
      await press(send);
      await confirmation.waitFor();
      await press(confirm);
      await written(conversation.topic_id, cross);
      assert.equal(sends.at(-1).target.topic_id, conversation.topic_id);

      await open(archived, archivedMessage);
      await contains(label, titleArchived);
      await contains(label, 'Archived');
      const archiveWords = 'We used the small room by the courtyard.';
      const beforeArchive = sends.length;
      await field.fill(archiveWords);
      await press(send);
      await confirmation.waitFor();
      await contains(confirmation, 'Send to an archived topic?');
      await contains(confirmation, titleArchived);
      await shot('archived');
      await page.keyboard.press('Escape');
      await confirmation.waitFor({ state: 'hidden' });
      assert.equal(sends.length, beforeArchive);
      assert.equal(await field.inputValue(), archiveWords);
      await press(send);
      await confirmation.waitFor();
      await press(confirm);
      await written(archived, archiveWords, archivedMessage);
      assert.equal(preparations.at(-1).expected.reply_archive_confirmed, true);

      await open(race, raceMessage);
      const raceWords = 'I can cover the opening.';
      await field.fill(raceWords);
      await press(send);
      const deadline = Date.now() + 8000;
      while (!raceReply && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 80));
      assert.equal(raceReply?.error?.code, 'REPLY_TOPIC_ARCHIVED');
      assert.ok(!(await list(race)).some(row => row.body === raceWords));
      assert.equal(preparations.at(-1).expected.reply_archive_confirmed, false);

      // On the phone retain a real refused reply as the older Reader did,
      // without the archive choice. At 1280 retain an explicit false.
      // In both cases the review runs the current app module.
      if (phone) {
        await page.route(modulePattern('reader.mjs'), async route => {
          const response = await route.fetch(), body = await response.text();
          const legacy = body.replace(/const archive = editor\.sourceRef\?\.kind === 'message'[^;]+;/u, 'const archive = undefined;');
          assert.notEqual(legacy, body);
          await route.fulfill({ response, body: legacy });
        });
      }
      await open(recovery, recoveryMessage);
      const recoveredWords = 'We can use the courtyard entrance.';
      await field.fill(recoveredWords);
      await press(send);
      const reviewButton = page.getByRole('button', { name: '1 reply may not have sent. Review', exact: true }).first();
      await reviewButton.waitFor();
      assert.equal(originalRefusal.error.code, 'REVISION_CONFLICT');
      assert.equal(Object.hasOwn(originalPreparation.expected, 'reply_archive_confirmed'), !phone);
      assert.equal(originalPreparation.expected.reply_archive_confirmed, phone ? undefined : false);
      await archive(recovery);
      const review = page.locator('#version-review');
      const prepareAgain = review.getByRole('button', { name: 'Prepare this reply again' });
      await press(reviewButton);
      await press(prepareAgain);
      const acknowledge = review.getByRole('checkbox');
      await press(acknowledge);
      const beforeRecovery = [preparations.length, sends.length];
      await press(prepareAgain);
      await page.waitForFunction(() => document.querySelector('#reply-target-confirm').open ||
        !document.querySelector('#version-review').open);
      assert.equal(await confirmation.isVisible(), true,
        'The archive warning must open before correction sends. Published copies: ' +
        (await list(recovery)).filter(row => row.body === recoveredWords).length);
      await contains(confirmation, 'Send to an archived topic?');
      await contains(confirmation, 'Venue notes');
      await contains(confirmation, 'Which entrance can we use?');
      assert.equal(await cancel.evaluate(button => button.ownerDocument.activeElement === button), true);
      await shot('archived-recovery');
      await press(cancel);
      await confirmation.waitFor({ state: 'hidden' });
      assert.deepEqual([preparations.length, sends.length], beforeRecovery);
      await contains(review, recoveredWords);
      assert.ok(!(await list(recovery)).some(row => row.body === recoveredWords));
      await press(prepareAgain);
      await confirmation.waitFor();
      await press(confirm);
      await written(recovery, recoveredWords, recoveryMessage);
      assert.deepEqual([preparations.length, sends.length], beforeRecovery.map(count => count + 1));
      const replacement = preparations.at(-1);
      assert.equal(replacement.expected.reply_archive_confirmed, true);
      assert.notEqual(replacement.args.submission_id, originalPreparation.args.submission_id);
      assert.notEqual(replacement.operation_id, originalPreparation.operation_id);
      assert.notEqual(replacement.args.send_operation_id, originalPreparation.args.send_operation_id);
      const originalReceipt = await control({ method: 'agent_view', actor, name: 'operation',
        args: { operation_id: originalPreparation.operation_id } });
      assert.equal(originalReceipt.error.code, 'REVISION_CONFLICT');
      assert.deepEqual(errors, []);
      cases.push({ width, sameTopicNavigation: true, crossCancelled: true, crossConfirmed: true,
        archiveCancelled: true, archiveConfirmed: true, archiveRace: raceReply.error.code,
        priorArchiveDecision: phone ? 'absent' : false, recoveryCancelled: true, recoveryConfirmed: true });
    } catch (error) {
      await shot('failure').catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await writeFile(output + '/report.json', JSON.stringify(cases, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  assert.equal(result.code, 0);
}

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const engine = process.env.AIM_BROWSER ?? 'chromium';
const type = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const clockFile = join(out, 'fixture-act-clock');
const base = Date.now();
await writeFile(clockFile, String(base));
// Keep the real HTTP fixture and Store. Freeze only the clocks that record
// message and cover acts, so the test can resolve a ten-minute boundary.
const fixture = spawn('/usr/bin/python3', ['-B', '-c', `
from pathlib import Path
import runpy
import sys
from aim_next import conversation, stacks

clock = Path(sys.argv[1])
stacks._now_ms = conversation._now_ms = lambda: int(clock.read_text())
sys.argv = sys.argv[2:]
sys.path.insert(0, str(Path(sys.argv[0]).resolve().parent))
runpy.run_path(sys.argv[0], run_name="__main__")
`, clockFile, 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const question = '🌱 Which payment schedule should the delivery team use for the workshop when the review moves to Friday?';
const latest = 'Pay after review';
const excerpt = `${question} → ${latest}`;
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const report = [];
  for (const width of [390, 1280]) {
    const topic = `decided-${width}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Build path' }] });
    // Restore the fixture time for the separate topic in this viewport.
    await writeFile(clockFile, String(base));
    const { message_id: root } = await commit({
      method: 'agent_message', operation_id: topic + '-root', sender: agent, topic_id: topic,
      join: true, source: 'topic', addressees: [actor], intent: 'tell',
      body: 'The build path for this week.', divergence_reason: 'Open an isolated build path fixture.',
    });
    const writeCover = (key, stands) => commit({
      method: 'stack_act', operation_id: topic + '-cover-' + key, kind: 'stack.cover',
      sender: agent, message_id: root, args: { stands, nature: 'Build',
        sections: { when: '| Step | State |\n| --- | --- |\n| Build | done |\n| Review | now |\n| Land | next |' } },
    });
    const ask = async (key, text, choice, askRoot = root, askTopic = topic) => {
      const cover = await view('dossier_cover', { message_id: askRoot });
      return (await commit({
        method: 'agent_message', operation_id: askTopic + '-ask-' + key, sender: agent, topic_id: askTopic,
        join: key === 'answer-only-first', whole_topic: true, body: text,
        post_args: { reply_to: askRoot, intent: 'ask', addressees: [actor],
          reply_without_quote: 'The choice concerns the whole build path.',
          ask_wait: { root_id: askRoot, cover_revision: cover.cover_revision, questions: [{
            actor_id: actor, text, options: ['Leave it as is', choice], default: 'Leave it as is', reason: null,
          }] } },
      })).message_id;
    };
    await writeCover('first', 'The build path keeps its decisions.');
    const olderId = await ask('older', 'Where should the build notes go?', 'Use the notebook');
    const context = await browser.newContext({ viewport: { width, height: 940 }, hasTouch: width === 390,
      deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.clock.setFixedTime(new Date(base));
    const queries = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') queries.push(request.postDataJSON()?.name);
    });
    const dossier = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
    const cover = dossier.locator(':scope > .dossier-cover');
    const decided = cover.locator('.cover-decided');
    const summary = decided.locator('summary');
    const rows = decided.locator('.cover-decision-row');
    const chosen = text => cover.locator('.cover-wait .ask-choice-chip[data-result=chosen]').filter({ hasText: text });
    const pick = async (askId, text, choiceCover = cover, choiceRoot = root) => {
      const button = choiceCover.getByRole('button', { name: text, exact: true });
      await (width === 390 ? button.tap() : button.click());
      await choiceCover.locator('.cover-wait .ask-choice-chip[data-result=chosen]').filter({ hasText: text }).waitFor();
      const answered = await view('dossier_cover', { message_id: choiceRoot });
      const selected = answered.answered_choices.find(item => item.ask_id === askId);
      await commit({ method: 'agent_read_and_ack', sender: agent, message_id: selected.answer.reply_id,
        operation_id: topic + '-ack-' + askId });
    };
    const visit = async () => {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await cover.waitFor();
    };
    try {
      await visit();
      await pick(olderId, 'Use the notebook');
      await writeFile(clockFile, String(base + 1000));
      const latestId = await ask('latest', question, latest);
      await pick(latestId, latest);
      assert.equal(await decided.count(), 0, 'both settled choices initially stay with the waits');
      await writeFile(clockFile, String(base + 661_000));
      await page.clock.setFixedTime(new Date(base + 661_000));
      await visit();
      await chosen(latest).waitFor();
      assert.equal(await decided.count(), 0, 'clock drift and a reload leave the cover in place');
      const revision = (await writeCover('older-now', 'The cover was written after the decisions aged.')).cover_revision;
      await decided.waitFor();
      assert.equal(await decided.evaluate(node => node.open), false);
      assert.equal(await summary.locator('.cover-decision-count').textContent(), '2');
      assert.equal(await summary.locator('.cover-section-peek .cover-decision-clip').textContent(), latest);
      assert.equal(await rows.first().isVisible(), false);
      await decided.screenshot({ path: join(out, `${width}-folded.png`), animations: 'disabled' });

      const recentId = await ask('recent', 'Who should send the checklist?', 'Let the reviewer send it');
      await pick(recentId, 'Let the reviewer send it');
      await writeFile(clockFile, String(base + 961_000));
      await page.clock.setFixedTime(new Date(base + 961_000));
      await writeCover('recent-still-inline', 'The build is ready for review.');
      await visit();
      await chosen('Let the reviewer send it').waitFor();
      assert.equal(await summary.locator('.cover-decision-count').textContent(), '2');
      await cover.screenshot({ path: join(out, `${width}-cover-recent.png`), animations: 'disabled' });
      const countBefore = queries.length;
      await (width === 390 ? summary.tap() : summary.click());
      await rows.first().waitFor();
      assert.equal(await decided.evaluate(node => node.open), true);
      assert.deepEqual(await rows.locator('.cover-decision-option').allTextContents(), [latest, 'Use the notebook']);
      assert.equal(await rows.locator('button').count(), 0);
      assert.equal(await rows.locator('time').count(), 2);
      assert.equal(await rows.first().locator('.cover-decision-option').evaluate(node =>
        node.scrollWidth <= node.clientWidth + 1), true, 'the short choice stays fully visible with a long question');
      assert.equal(await chosen('Let the reviewer send it').count(), 1);
      for (const layout of await rows.evaluateAll(items => items.map(row => {
        const box = row.getBoundingClientRect();
        const question = row.querySelector('.cover-decision-question').getBoundingClientRect();
        const arrow = row.querySelector('.cover-decision-arrow').getBoundingClientRect();
        const option = row.querySelector('.cover-decision-option').getBoundingClientRect();
        const credit = row.querySelector('.cover-decision-credit').getBoundingClientRect();
        return {
          questionWidth: question.width, rowWidth: box.width,
          questionBottom: question.bottom, optionTop: option.top,
          arrowBottom: arrow.bottom, optionBottom: option.bottom, creditTop: credit.top, creditBottom: credit.bottom,
          height: box.height, lineHeight: parseFloat(getComputedStyle(row).lineHeight),
          scrollWidth: row.scrollWidth,
        };
      }))) {
        assert.ok(layout.scrollWidth <= layout.rowWidth + 1, 'the decision stays within the cover');
        assert.ok(Math.abs(layout.arrowBottom - layout.optionBottom) <= 1, 'the arrow and choice share a line');
        assert.ok(layout.creditTop < layout.optionBottom && layout.creditBottom > layout.optionTop,
          'the credit shares the choice line');
        if (width === 390) {
          assert.ok(layout.questionWidth >= layout.rowWidth - 1, 'the narrow question uses the full row');
          assert.ok(layout.questionBottom <= layout.optionTop + 1, 'the choice starts on the second line');
          assert.ok(layout.height <= layout.lineHeight * 2 + 8, 'the narrow decision fits two lines');
        } else {
          assert.ok(layout.height <= layout.lineHeight + 5, 'the wide decision fits one line');
        }
      }
      assert.equal(queries.slice(countBefore).includes('source'), false, 'disclosing history needs no source read');
      await decided.screenshot({ path: join(out, `${width}-open.png`), animations: 'disabled' });
      await cover.screenshot({ path: join(out, `${width}-cover-open.png`), animations: 'disabled' });
      await visit();
      await rows.first().waitFor();
      assert.equal(await decided.evaluate(node => node.open), true, 'the reader’s open choice survives reload');

      const selection = await view('dossier_cover', { message_id: root });
      assert.ok(selection.cover_revision >= revision);
      const answers = selection.answered_choices;
      const answer = answers.find(row => row.ask_id === latestId).answer;
      assert.ok(answers.some(row => row.ask_id === olderId) && answers.some(row => row.ask_id === recentId));
      if (width === 390) {
        await page.clock.setFixedTime(new Date(base + 3 * 86_400_000));
        for (const narrowWidth of [390, 320]) {
          await page.setViewportSize({ width: narrowWidth, height: 940 });
          await visit();
          const credit = rows.first().locator('.cover-decision-credit');
          const time = credit.locator('time');
          await time.waitFor();
          assert.match(await time.textContent(), / [A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2}$/);
          const fits = await credit.evaluate(node => {
            const person = node.firstElementChild.getBoundingClientRect();
            const time = node.lastElementChild.getBoundingClientRect();
            return person.width > 0 && time.right <= node.getBoundingClientRect().right + 1;
          });
          assert.ok(fits, `a dated credit leaves room for the person at ${narrowWidth}px`);
        }
      }
      if (width === 1280) {
        const questionWords = rows.first().locator('.cover-decision-question');
        await questionWords.scrollIntoViewIfNeeded();
        const point = await questionWords.evaluate(node => {
          const box = node.getBoundingClientRect();
          return { x: box.left + 8, y: box.top + box.height / 2 };
        });
        await page.mouse.move(point.x - 9, point.y);
        await page.mouse.move(point.x, point.y);
        await page.waitForFunction(text => [...(CSS.highlights?.get('cover-lit-passage') ?? [])]
          .map(range => range.toString()).includes(text), excerpt);
        await page.keyboard.press('Enter');
        const composer = page.locator(`#reply-${root}-composer`);
        const field = composer.locator(`#reply-${root}-writing-body`);
        await field.waitFor();
        assert.equal(await field.inputValue(), `> ${excerpt}\n\n`);
        assert.match(await composer.locator('.cover-quote-attribution').textContent(), /Decided/);
        await field.press('End');
        await field.pressSequentially('Check the recorded decision.');
        await composer.locator(`#reply-${root}-send`).click();
        let sent;
        for (let attempt = 0; attempt < 50 && !sent; attempt++) {
          const posted = await view('topic_messages', { topic_id: topic, direction: 'before', limit: 20 });
          sent = posted.items.find(item => item.body === `> ${excerpt}\n\nCheck the recorded decision.`);
          if (!sent) await page.waitForTimeout(100);
        }
        assert.ok(sent, 'Core committed the exact decision quote');
        assert.equal(sent.reply_to, root);
        const canonical = await view('source', { source_ref: { kind: 'message', id: sent.id } });
        assert.ok(Array.isArray(canonical.quotes), JSON.stringify(canonical));
        assert.equal(canonical.quotes[0].source.part, `decision.${answer.reply_id}`);
        assert.equal(canonical.quotes[0].end, Array.from(excerpt).length);

      }
      await page.setViewportSize({ width, height: 940 });
      const answerOnlyStart = base + 1_000_000;
      await writeFile(clockFile, String(answerOnlyStart));
      const answerOnlyTopic = topic + '-answers';
      await control({ method: 'navigation_topics', topics: [{ id: answerOnlyTopic, title: 'Open dossiers that stay short' }] });
      const { message_id: answerOnlyRoot } = await commit({
        method: 'agent_message', operation_id: topic + '-answer-only-root', sender: 'person', topic_id: answerOnlyTopic,
        whole_topic: true, body: 'A cover with choices only.',
      });
      const answerOnly = page.locator(`#messages .reply-stack[data-stack="${answerOnlyRoot}"] > .dossier-cover`);
      const visitAnswerOnly = async () => {
        await page.goto(origin + '/?topic=' + answerOnlyTopic);
        await page.locator('body[data-ready=true]').waitFor();
        await answerOnly.waitFor();
      };
      const firstId = await ask('answer-only-first', 'Where do the notes go?', 'In the Notebook', answerOnlyRoot, answerOnlyTopic);
      await visitAnswerOnly();
      await pick(firstId, 'In the Notebook', answerOnly, answerOnlyRoot);
      const fallback = answerOnly.getByRole('button', { name: 'Reply below', exact: true });
      await fallback.waitFor();
      assert.equal(await answerOnly.locator('.cover-ask-field').isVisible(), false);
      assert.equal(await fallback.isEnabled(), true);
      assert.equal((await fallback.boundingBox()).height, width === 390 ? 44 : 28);
      await answerOnly.screenshot({ path: join(out, `${width}-reply-below.png`), animations: 'disabled' });
      await (width === 390 ? fallback.tap() : fallback.click());
      const normalReply = page.locator(`#reply-${answerOnlyRoot}-writing-body`);
      await normalReply.waitFor();
      assert.equal(await normalReply.inputValue(), '');

      const namer = 'fixture-outside-agent';
      await commit({ method: 'agent_message', operation_id: topic + '-namer-join', sender: namer,
        topic_id: answerOnlyTopic, join: true, whole_topic: true, body: 'I can check the venue.',
        post_args: { reply_to: answerOnlyRoot, reply_without_quote: 'This covers the whole fixture dossier.' } });
      await commit({ method: 'stack_act', kind: 'stack.name', operation_id: topic + '-name-answer-only',
        sender: namer, message_id: answerOnlyRoot, args: { name: 'Open dossiers that stay short' } });
      const finalQuestion = 'How should open dossiers work?\n\nKeep the record readable.', finalOption = 'B · Keep what matters';
      const fullDecision = `${finalQuestion} → ${finalOption}`;
      const quotedDecision = fullDecision.split('\n').map(line => '> ' + line).join('\n');
      const finalId = await ask('answer-only-final', finalQuestion, finalOption, answerOnlyRoot, answerOnlyTopic);
      await visitAnswerOnly();
      assert.equal(await answerOnly.locator('.cover-decided').count(), 0);
      const answerOnlyEnd = answerOnlyStart + 600_000;
      await writeFile(clockFile, String(answerOnlyEnd));
      await page.clock.setFixedTime(new Date(answerOnlyEnd));
      await pick(finalId, finalOption, answerOnly, answerOnlyRoot);
      const askField = answerOnly.locator('.cover-ask-field:enabled');
      await askField.waitFor();
      assert.equal(await askField.getAttribute('placeholder'), `Ask ${namer} about this…`);
      const afterFinalWait = await view('dossier_cover', { message_id: answerOnlyRoot });
      assert.equal(afterFinalWait.cover, null, 'only the recorded choices remain');
      assert.equal(afterFinalWait.answered_choices_at_ms, answerOnlyEnd);
      const chosenReply = afterFinalWait.answered_choices.find(choice => choice.ask_id === finalId).answer.reply_id;
      const sendAsk = async followUp => {
        await askField.fill(followUp);
        const send = answerOnly.getByRole('button', { name: 'Ask', exact: true });
        await (width === 390 ? send.tap() : send.click());
        let asks = [];
        for (let attempt = 0; attempt < 50 && !asks.length; attempt++) {
          const recorded = await view('topic_messages', { topic_id: answerOnlyTopic, direction: 'before', limit: 20 });
          asks = recorded.items.filter(item => item.body === `${quotedDecision}\n\n${followUp}`);
          if (!asks.length) await page.waitForTimeout(100);
        }
        assert.equal(asks.length, 1, 'the decision-only Ask sends exactly once');
        assert.equal(asks[0].reply_to, answerOnlyRoot);
        const sent = await view('source', { source_ref: { kind: 'message', id: asks[0].id } });
        assert.equal(sent.intent, 'ask');
        assert.deepEqual(sent.addressees, [namer]);
        assert.deepEqual(sent.quotes, [{ source: { kind: 'cover', id: answerOnlyRoot,
          revision: afterFinalWait.cover_revision, part: `decision.${chosenReply}` },
          start: 0, end: Array.from(fullDecision).length, excerpt: fullDecision, section: 'Decided' }]);
      };
      await sendAsk('Can you confirm the schedule?');

      await visitAnswerOnly();
      const folded = answerOnly.locator('.cover-decided summary');
      await folded.waitFor();
      assert.equal(await folded.locator('.cover-decision-count').textContent(), '1');
      assert.equal(await folded.locator('.cover-decision-clip').textContent(), 'In the Notebook');
      assert.equal(await answerOnly.getAttribute('data-cover-quote-revision'), String(afterFinalWait.cover_revision));
      const inline = answerOnly.locator('.cover-wait .ask-choice-chip[data-result=chosen]');
      assert.equal(await inline.count(), 1);
      assert.match(await inline.textContent(), /Keep what matters/);
      await answerOnly.screenshot({ path: join(out, `${width}-answer-only.png`), animations: 'disabled' });
      await askField.waitFor();
      assert.equal(await askField.getAttribute('placeholder'), `Ask ${namer} about this…`);
      await sendAsk('Can you confirm the venue?');
      report.push({ width, foldedDefault: true, savedOpen: true, recentInline: true, newestFirst: true,
        decisionLines: width === 390 ? 2 : 1, answerOnly: true, answerOnlyAsk: true, sentQuote: width === 1280 });
    } finally {
      await context.close();
    }
  }
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}

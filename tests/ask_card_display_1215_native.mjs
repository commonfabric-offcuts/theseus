import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const { [engine]: browserType } = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
await mkdir(output, { recursive: true });
// Reproduce historical waits that predate open-answer validation. Modern
// questions still use Core's regular validation, projections and HTTP reads.
const generated = [
  'No choices or default were supplied; waiting for your response.',
  'No choices were supplied; waiting for your response.',
  'The topic started waiting for your reply.',
];
const legacyWaits = `
import json
import runpy
import sys
from aim_next import ask_cover
legacy = set(json.loads(sys.argv.pop(1)))
validate = ask_cover.open_answer_reason
ask_cover.open_answer_reason = lambda reason: reason in legacy or validate(reason)
runpy.run_path('tests/fixtures/ui_http.py', run_name='__main__')
`;
const fixture = spawn('/usr/bin/python3', ['-B', '-c', legacyWaits, JSON.stringify(generated), '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;
const topic = 'ask-card-display-1215';

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const other = 'fixture-other-person';
  const second = await control({ method: 'second_reader', actor_id: other, workspace_id: 'w1' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop decisions', participants: [other, agent] }] });

  const repeated = 'Which schedule should we send?', different = 'Who should get the first copy?';
  const paragraphs = ['The workshop starts early.', 'Send the file before people book their travel.'];
  const quoted = 'The desk closes at noon.';
  const distinctOpening = 'The coordinators have copies already.';
  const explicit = 'Only you can check the certificate, so please copy the name and spelling from the original record. Include the registration number and any notes printed below it so that we can tell it apart from the older registration.';
  const post = async (key, text, body, { options = [], fallback = null, reason = null, goAhead = false } = {}) => {
    const result = await control({ method: 'agent_message', operation_id: '1215-' + key,
      topic_id: topic, sender: agent, join: true, whole_topic: true, read: true, body,
      post_args: { addressees: [actor], intent: 'ask', go_ahead: goAhead,
        divergence_reason: 'Keep each workshop decision in its own dossier.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text, options, default: fallback, reason }] },
      } });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  };
  const permission = 'We need your approval before sending the registration.';
  const ids = {
    repeated: await post('repeated', repeated, ['', repeated, ...paragraphs].join('\n\n'),
      { options: ['Morning schedule', 'Afternoon schedule'], fallback: 'Morning schedule' }),
    different: await post('different', different, [distinctOpening, different].join('\n\n'), { reason: explicit }),
    fallback: await post('fallback', repeated, [`> ${quoted}`, repeated, ...paragraphs].join('\n\n'),
      { options: ['Morning schedule', 'Afternoon schedule'], fallback: 'Next week' }),
    permission: await post('permission', 'Can we send it?', 'Can we send it?', { reason: permission, goAhead: true }),
    legacyDefault: await post('legacy-default', 'Which day works?', 'Which day works?',
      { fallback: 'Tuesday', reason: generated[1] }),
  };
  for (const [index, reason] of generated.entries()) {
    const question = 'Which registration does the desk need for session ' + (index + 1) + '?';
    ids[index] = await post('placeholder-' + index, question, question, { reason });
  }

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const [role, host] of [['asked', origin], ['other', second.origin]]) {
    const mobile = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 920 },
      isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', colorScheme: mobile ? 'dark' : 'light' });
    page.setDefaultTimeout(9000);
    const receipt = { width, role, errors: [] };
    report.cases.push(receipt);
    page.on('pageerror', error => receipt.errors.push(error.message));
    try {
      await page.goto(host + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const wait = id => page.locator('#messages > .reply-stack[data-stack="' + id + '"] .dossier-cover .cover-wait');
      const question = wait(ids.repeated);
      const withReason = wait(ids.different);
      await question.waitFor();
      await withReason.waitFor();

      const defaultChip = question.locator('.ask-choice-chip').filter({ hasText: /· default/ });
      receipt.defaultChip = await defaultChip.innerText();
      assert.match(receipt.defaultChip, /^Morning schedule\s*· default$/u);
      assert.equal(await question.locator('.cover-note').count(), 0);
      const defaultLabel = role === 'asked' ? "If you don't answer" : `If ${actor} doesn't answer`;
      const literalFallback = wait(ids.fallback);
      const fallback = literalFallback.locator('.cover-note');
      receipt.defaultText = await fallback.innerText();
      assert.equal(receipt.defaultText, `${defaultLabel}: Next week.`);
      assert.doesNotMatch(await literalFallback.innerText(), /Default: Next week/);
      const legacyDefault = await wait(ids.legacyDefault).innerText();
      assert.ok(legacyDefault.includes(`${defaultLabel}: Tuesday.`));
      assert.ok(!legacyDefault.includes(generated[1]));

      if (role === 'asked') {
        assert.equal(await question.locator('.cover-wait-question').innerText(), repeated);
        assert.deepEqual(await question.locator('.cover-choice-message .md-block').allInnerTexts(), paragraphs);
        assert.equal(await literalFallback.locator('.cover-wait-question').innerText(), repeated);
        const quoteContext = literalFallback.locator('.cover-choice-message');
        const quoteBlocks = await quoteContext.locator(':scope > .md-block').allInnerTexts();
        assert.deepEqual(quoteBlocks.map(text => text.trimEnd()), [quoted, ...paragraphs]);
        assert.equal((await quoteContext.locator('.md-quote').innerText()).trimEnd(), quoted);
        assert.deepEqual(await withReason.locator('.cover-choice-message .md-block').allInnerTexts(), [distinctOpening, different]);
        assert.deepEqual(await withReason.locator(':scope > .cover-wait-question, :scope > .cover-open-answer-reason, :scope > .cover-wait-reply').allInnerTexts(),
          [different, explicit, 'Reply']);
      }
      const note = withReason.locator('.cover-open-answer-reason');
      assert.equal(await note.innerText(), explicit);
      const permissionAsk = wait(ids.permission);
      assert.equal(await permissionAsk.locator('.cover-open-answer-reason').innerText(), permission);
      assert.equal(await permissionAsk.locator('button.cover-answer').count(), role === 'asked' ? 2 : 0);
      receipt.reasonLayout = await note.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()];
        const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
        return { lines: lines.length, within: lines.every(line => line.left >= rect.left - 1 &&
          line.right <= rect.right + 1 && line.bottom <= rect.bottom + 1),
          unclipped: style.overflowY === 'visible', muted: style.color };
      });
      assert.ok(receipt.reasonLayout.lines > 1 && receipt.reasonLayout.within && receipt.reasonLayout.unclipped);
      assert.equal(receipt.reasonLayout.muted, await fallback.evaluate(node => getComputedStyle(node).color));
      for (const [index, reason] of generated.entries()) {
        const row = wait(ids[index]);
        assert.equal(await row.locator('.cover-open-answer-reason').count(), 0);
        assert.ok(!(await row.innerText()).includes(reason));
      }
      assert.deepEqual(receipt.errors, []);
      receipt.passed = true;
    } finally { await page.close(); }
  }
} catch (error) {
  report.failure = String(error.stack ?? error);
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}

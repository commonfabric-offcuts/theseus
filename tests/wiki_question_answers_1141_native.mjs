import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, look] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine) && ['black', 'paper'].includes(look));
await mkdir(output, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-questions-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const ids = await control({ method: 'wiki_answered_setup' });
  const phone = engine === 'webkit';
  browser = await browserType.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: phone ? 390 : 1280, height: 844 },
    hasTouch: phone, isMobile: phone, colorScheme: look === 'paper' ? 'light' : 'dark' });
  page.setDefaultTimeout(10000);
  await page.addInitScript(appearance => localStorage.setItem('theseus-look', appearance), look);
  const reads = [], faults = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON());
  });
  page.on('pageerror', error => faults.push(error.message));
  const press = node => phone ? node.tap() : node.click();

  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.equal(reads.filter(read => read.name.startsWith('knowledge')).length, 0, 'opening a topic does not read Wiki answers');
  await press(page.getByRole('tab', { name: /^Knowledge/ }));
  await press(page.getByRole('button', { name: 'Pier Survey Learns', exact: true }));
  const frame = page.locator('.wiki-page-frame');
  if (phone) await press(frame.getByRole('button', { name: /^Contents/ }));
  await press(frame.getByRole('link', { name: /^Pier Questions(?: New)?$/ }));
  await frame.getByRole('heading', { name: 'Pier Questions', exact: true }).waitFor();
  const questions = frame.getByRole('tab', { name: 'Open questions' });
  if (await questions.getAttribute('aria-selected') !== 'true') await press(questions);
  const row = id => frame.locator(`.wiki-prose-fact:has([data-question-fact="${id}"])`);
  const single = row(ids.single), multiple = row(ids.multiple), pending = row(ids.pending);
  const answer = single.getByRole('button', { name: /^Answered · The east gate is open/ });
  const contested = multiple.locator('.wiki-question-tools')
    .getByRole('button', { name: 'Contested · The survey team checked on Tuesday.' });
  const more = multiple.getByRole('button', { name: '+1 more', exact: true });
  await answer.waitFor();
  await contested.waitFor();
  await pending.getByRole('button', { name: 'Answer', exact: true }).waitFor();
  const modes = frame.getByRole('group', { name: 'Page view' });
  const checkDiscussion = async () => {
    await press(modes.getByRole('button', { name: 'Fields', exact: true }));
    const field = frame.locator(`.wiki-field-row[data-fact-row="${ids.single}"]`);
    await field.getByRole('button', { name: /^Discuss / }).filter({ hasText: '1' }).waitFor();
    await field.getByRole('button', { name: /^Answered · The east gate is open/ }).waitFor();
    await press(modes.getByRole('button', { name: 'Read', exact: true }));
    await answer.waitFor();
  };
  await checkDiscussion();
  assert.equal(await single.getByRole('button', { name: 'Answer', exact: true }).count(), 0);
  assert.equal(await single.getByRole('button', { name: /^Ask/ }).count(), 0);
  assert.equal(await single.getByRole('button', { name: /more/ }).count(), 0);
  assert.equal(reads.filter(read => read.name === 'knowledge_question_answers').length, 0);
  const positions = await frame.locator('.wiki-prose-fact > .wiki-question-host').evaluateAll(rows => rows.map(row => row.dataset.questionFact));
  assert.deepEqual(new Set(positions), new Set([ids.single, ids.multiple, ids.pending]));

  const clamped = await answer.locator('.wiki-question-answer-words').evaluate(words => {
    const lines = getComputedStyle(words).webkitLineClamp;
    const clamped = words.getBoundingClientRect();
    // Some engines exclude lines dropped by line-clamp from scrollHeight.
    words.style.width = clamped.width + 'px';
    words.style.webkitLineClamp = 'none';
    const hiddenWords = words.getBoundingClientRect().height > clamped.height;
    words.style.removeProperty('width');
    words.style.removeProperty('-webkit-line-clamp');
    return { lines, hiddenWords };
  });
  assert.deepEqual(clamped, { lines: '2', hiddenWords: true });
  const checkReadingStyle = async (control, labelColor) => {
    const style = await control.evaluate((button, token) => {
      const words = getComputedStyle(button.querySelector('.wiki-question-answer-words'));
      const label = getComputedStyle(button.querySelector('strong'));
      const surface = getComputedStyle(button.closest('.wiki-page-frame'));
      const question = getComputedStyle(button.closest('.wiki-prose-fact').querySelector('.wiki-question-words'));
      const canvas = document.createElement('canvas').getContext('2d');
      const normalized = color => {
        canvas.fillStyle = color;
        return canvas.fillStyle;
      };
      const luminance = color => color.match(/[\d.]+/g).slice(0, 3).map(Number).map(channel => {
        const value = channel / 255;
        return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
      }).reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
      const contrast = color => {
        const colors = [luminance(color), luminance(surface.backgroundColor)].sort((a, b) => b - a);
        return (colors[0] + .05) / (colors[1] + .05);
      };
      return {
        readingFont: words.fontFamily === question.fontFamily,
        pageInk: words.color === surface.color,
        smallLabel: parseFloat(label.fontSize) < parseFloat(words.fontSize),
        labelColor: normalized(label.color) === normalized(surface.getPropertyValue(token).trim()),
        answerContrast: contrast(words.color),
        labelContrast: contrast(label.color),
      };
    }, labelColor);
    const { answerContrast, labelContrast, ...readingStyle } = style;
    assert.deepEqual(readingStyle, { readingFont: true, pageInk: true, smallLabel: true, labelColor: true });
    assert.ok(answerContrast >= 4.5 && labelContrast >= 4.5, JSON.stringify(style));
    return { answerContrast, labelContrast };
  };
  await checkReadingStyle(answer, '--knowledge-accent');
  const contrast = await checkReadingStyle(contested, '--knowledge-amber');
  await single.screenshot({ path: join(output, engine + '-' + look + '-answered.png') });
  await multiple.screenshot({ path: join(output, engine + '-' + look + '-contested.png') });

  const card = frame.getByRole('dialog', { name: 'Fact card' });
  const showFact = async (control, factId, words) => {
    const read = page.waitForResponse(response => {
      const request = response.request();
      if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/view') return false;
      const body = request.postDataJSON();
      return body.name === 'knowledge_fact' && body.args.fact_id === factId && response.ok();
    });
    await press(control);
    await read;
    await card.getByText(words, { exact: false }).first().waitFor();
    await press(card.getByRole('button', { name: 'Close', exact: true }));
    await card.waitFor({ state: 'hidden' });
    assert.equal(await control.evaluate(button => document.activeElement === button), true);
  };
  await showFact(answer, ids.east, 'The east gate is open.');
  await showFact(contested, ids.newest, 'The survey team checked on Tuesday.');
  // Keep the fixture small while exercising the older answer on a loaded continuation page.
  await page.route('**/api/view', route => {
    const body = route.request().postDataJSON();
    if (body?.name !== 'knowledge_question_answers') return route.continue();
    return route.continue({ postData: { ...body, args: { ...body.args, limit: 1 } } });
  });
  await press(more);
  const picker = multiple.getByRole('group', { name: 'Linked answers' });
  const list = picker.locator('.wiki-question-choices');
  await press(picker.getByRole('button', { name: 'More facts', exact: true }));
  const previous = list.getByRole('button', { name: 'Answered · The keeper checked on Monday.' });
  await previous.waitFor();
  assert.deepEqual(await list.getByRole('button').allTextContents(), [
    'Contested · The survey team checked on Tuesday.', 'Answered · The keeper checked on Monday.',
  ]);
  assert.equal(reads.filter(read => read.name === 'knowledge_question_answers').length, 2);
  await checkReadingStyle(previous, '--knowledge-accent');
  await checkReadingStyle(list.getByRole('button', { name: /^Contested/ }), '--knowledge-amber');
  await list.screenshot({ path: join(output, engine + '-' + look + '-linked-answers.png') });
  await showFact(previous, ids.old, 'The keeper checked on Monday.');

  const changed = await control({ method: 'wiki_answered_dispute', fact_id: ids.old, revision: ids.old_revision });
  assert.equal(changed.status, 'committed', JSON.stringify(changed));
  const disputedOlder = list.getByRole('button', { name: 'Contested · The keeper checked on Monday.' });
  await disputedOlder.waitFor();
  assert.equal(await more.getAttribute('aria-expanded'), 'true');
  assert.equal(await disputedOlder.evaluate(button => document.activeElement === button), true);
  assert.equal(await contested.count(), 1, 'the newest summary is unchanged');
  await checkReadingStyle(disputedOlder, '--knowledge-amber');
  await press(multiple.getByRole('button', { name: 'Close choices' }));
  assert.equal(await more.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await frame.locator('.wiki-prose-fact > .wiki-question-host').evaluateAll(rows => rows.map(row => row.dataset.questionFact)), positions);
  await checkDiscussion();

  await press(modes.getByRole('button', { name: 'Fields', exact: true }));
  const field = frame.locator(`.wiki-field-row[data-fact-row="${ids.single}"]`);
  const discuss = field.getByRole('button', { name: /^Discuss / });
  await press(discuss);
  const originalDiscussion = field.getByText('Yesterday’s survey is in the log.');
  await originalDiscussion.waitFor();
  const eastDispute = await control({ method: 'wiki_answered_dispute', fact_id: ids.east, revision: ids.east_revision });
  assert.equal(eastDispute.status, 'committed', JSON.stringify(eastDispute));
  await field.getByRole('button', { name: /^Contested · The east gate is open/ }).waitFor();
  assert.equal(await discuss.getAttribute('aria-expanded'), 'true');
  await originalDiscussion.waitFor();
  const unanswered = frame.locator(`.wiki-field-row[data-fact-row="${ids.pending}"]`);
  const pendingDiscussion = unanswered.getByRole('button', { name: /^Discuss / });
  await press(pendingDiscussion);
  const pendingWords = unanswered.getByText('The estimate is still open.');
  await pendingWords.waitFor();
  const linked = await control({ method: 'wiki_answered_first_link', question: ids.pending });
  assert.equal(linked.status, 'committed', JSON.stringify(linked));
  await unanswered.getByRole('button', { name: 'Answered · The estimate is 20 meters.' }).waitFor();
  assert.equal(await pendingDiscussion.getAttribute('aria-expanded'), 'true');
  assert.ok(await pendingWords.isVisible());
  assert.deepEqual(faults, []);
  console.log(JSON.stringify({ engine, look, contrast, clamped, linkedReadsBeforeRefresh: 2, factCardsOpened: 3, stableQuestions: true }));
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}

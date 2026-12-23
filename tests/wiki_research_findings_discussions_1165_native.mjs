import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const width = Number(process.env.W ?? 1280);
const look = process.env.LOOK ?? 'black';
const output = process.argv[2];
const touch = width === 390;
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py',
  '--freshness', '--live', '--wiki-research-sections-fixture']);
const { control, exit, errors } = fixtureControl(fixture);

let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const seeded = await control({ method: 'wiki_research_sections_setup' });
  const addFinding = (key, words) => control({ method: 'wiki_research_sections_add', key,
    page: seeded.home, section: 'Findings', words, keeper: seeded.keeper });
  const earlyFinding = 'Sandpipers arrive in the early morning.';
  const early = await addFinding('seed-discussed-finding', earlyFinding);
  const sectionQuestion = await control({ method: 'wiki_research_section_question', wiki: seeded.wiki,
    page: seeded.home, words: 'Does this also happen on the west shore?' });
  assert.equal(sectionQuestion.changed, true);
  const post = (key, ref, body, replyTo) => control({ method: 'agent_message', operation_id: key,
    sender: seeded.keeper, whole_topic: true, body, post_args: { subjects: [{ kind: 'fact', ref }],
      ...(replyTo ? { reply_to: replyTo, reply_without_quote: 'Answering the whole finding question.' }
        : { divergence_reason: 'A finding needs its own survey note.' }) } });
  assert.equal((await post('1165-before-open', early.fact_id, 'The spring survey confirms this.')).status, 'committed');

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch,
    colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  const pageErrors = [], reads = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON());
  });
  await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
  const press = node => touch ? node.tap() : node.click();
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await press(page.getByRole('tab', { name: /^Knowledge/ }));
  const retry = touch && look === 'paper';
  let failSection = retry, failCount = retry;
  if (retry) {
    await page.route('**/api/view', route => {
      const { name, args } = route.request().postDataJSON();
      if (failSection && name === 'knowledge_page' && args.page_id === seeded.home && args.section === 'Findings'
          || failCount && name === 'knowledge_page_discussion_counts' && args?.refs?.includes(early.fact_id)) {
        return route.fulfill({ status: 400, json: { error: { code: 'FIXTURE', message: 'Read interrupted.' } } });
      }
      return route.continue();
    });
  }
  await press(page.getByRole('button', { name: 'Tidal ecology Learns', exact: true }));
  const frame = page.locator('.wiki-page-frame');
  const findings = frame.locator('.research-home-section[data-section="Findings"] .wiki-section-prose');
  const sentence = findings.getByRole('button', { name: 'The shoal shelters young fish.', exact: true });
  if (retry) {
    const sectionRetry = frame.locator('.research-home-section[data-section="Findings"]')
      .getByRole('button', { name: 'Retry section', exact: true });
    await sectionRetry.waitFor();
    failSection = false;
    await press(sectionRetry);
    const countRetry = frame.getByRole('button', { name: 'Retry discussion counts', exact: true });
    await countRetry.waitFor();
    failCount = false;
    await press(countRetry);
  }
  await sentence.waitFor();
  const ref = await sentence.getAttribute('data-fact-id');
  const countButton = id => findings.locator(`.wiki-discussion-button[data-subject="fact:${id}"]`);
  const inline = countButton(ref);
  await countButton(early.fact_id).filter({ hasText: '💬 1' }).waitFor();
  await countButton(sectionQuestion.fact_id).waitFor();
  assert.equal(await countButton(sectionQuestion.fact_id).textContent(), '💬');
  assert.equal(await inline.isVisible(), false, 'quiet finding marks stay out of the paragraph');
  assert.equal(reads.filter(call => call.name === 'knowledge_subject_messages').length, 0);
  const batches = reads.filter(call => call.name === 'knowledge_page_discussion_counts' &&
    call.args?.page_id === seeded.home && call.args?.refs?.includes(ref));
  if (retry) assert.ok(batches.length >= 2, 'Retry sends a new count batch');
  else assert.equal(batches.length, 1, 'visible findings share one cold count batch');
  assert.ok(batches.every(call => call.args.refs.includes(early.fact_id)));

  const firstSentence = await sentence.elementHandle();
  await press(sentence);
  const card = frame.getByRole('dialog', { name: 'Fact card' });
  const discuss = card.locator('.knowledge-card-actions .wiki-discussion-button');
  await press(discuss);
  const cardWriter = card.getByRole('textbox', { name: /^Reply about / });
  const question = 'Which survey took the first count?';
  await cardWriter.fill(question);
  await cardWriter.press('Meta+Enter');
  await card.getByText(question, { exact: true }).waitFor();
  await inline.filter({ hasText: '💬 1' }).waitFor();
  assert.equal(await sentence.evaluate((node, before) => node === before, firstSentence), true);
  await press(card.getByRole('button', { name: 'Close', exact: true }));
  await card.waitFor({ state: 'hidden' });

  const messages = await view('knowledge_subject_messages', { topic_id: 't1', kind: 'fact', ref });
  const root = messages.items.find(item => item.excerpt === question);
  assert.ok(root);
  if (touch) {
    const box = await inline.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
  }
  if (width === 1280 && look === 'black') {
    await inline.scrollIntoViewIfNeeded();
    const button = await inline.elementHandle();
    const box = await inline.boundingBox();
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(point.x, point.y);
    const revised = page.waitForResponse(response => {
      if (!response.url().endsWith('/api/view')) return false;
      const { name, args } = response.request().postDataJSON();
      return name === 'knowledge_research' && args.wiki_id === seeded.wiki && !args.section;
    });
    await page.mouse.down();
    try {
      const added = await addFinding('held-press', 'High tide covers the east shoal.');
      assert.ok(added.changed);
      await (await revised).finished();
      assert.equal(await inline.evaluate((node, { before, x, y }) =>
        node === before && node.contains(document.elementFromPoint(x, y)), { before: button, ...point }), true);
    } finally {
      await page.mouse.up();
    }
  } else await press(inline);
  const thread = findings.getByRole('region', { name: /^Discussion about / });
  const draft = 'Compare the west shore with the earlier count.';
  const writer = thread.getByRole('textbox', { name: /^Reply about / });
  await writer.waitFor();
  const saved = page.waitForResponse(response => {
    if (!response.url().endsWith('/api/command')) return false;
    const request = response.request().postDataJSON();
    return request.kind === 'draft.save' && request.args.body === draft;
  });
  await writer.fill(draft);
  assert.equal((await (await saved).json()).status, 'committed');
  const original = await writer.elementHandle();

  assert.equal((await post('1165-agent-reply', ref, 'The first count was at low tide.', root.message_id)).status, 'committed');
  await thread.getByText('The first count was at low tide.', { exact: true }).waitFor();
  // An unread badge shows new messages. Its accessible name still carries
  // the full message count, while the view distinguishes threads from replies.
  const checkCounts = async (roots, total) => {
    const result = await view('knowledge_subject_messages', { topic_id: 't1', kind: 'fact', ref });
    assert.equal(result.thread_count, roots);
    assert.equal(result.message_count, total);
    const unread = result.unread_count;
    assert.ok(Number.isInteger(unread) && unread >= 0 && unread <= total);
    await page.waitForFunction(({ button, total, unread }) => {
      const badge = button.querySelector('.discussion-unread');
      if (!unread) return !badge && button.textContent === '💬 ' + total;
      const expected = unread + ' new';
      return badge && !badge.hidden && badge.textContent === expected &&
        button.getAttribute('aria-label').endsWith(', ' + total + ' messages, ' + expected);
    }, { button: await inline.elementHandle(), total, unread });
  };
  await checkCounts(1, 2);
  assert.equal((await post('1165-agent-survey-note', ref, 'Another survey also found young fish.')).status, 'committed');
  await thread.getByText('Another survey also found young fish.', { exact: true }).waitFor();
  await checkCounts(2, 3);

  const change = 'A second shoal borders the inlet.';
  assert.equal((await addFinding('new-finding', change)).changed, true);
  await findings.getByRole('button', { name: change, exact: true }).waitFor();
  assert.equal(await writer.evaluate((node, before) => node === before, original), true);
  assert.equal(await writer.inputValue(), draft);
  assert.equal(await inline.getAttribute('aria-expanded'), 'true');
  await checkCounts(2, 3);
  assert.equal(await thread.evaluate((host, id) => {
    let above = host.parentElement.previousElementSibling;
    while (above?.matches('.wiki-prose-thread')) above = above.previousElementSibling;
    return Boolean(above?.querySelector(`[data-fact-id="${id}"]`));
  }, ref), true, 'the same thread stays beneath the paragraph of its own finding');

  await page.screenshot({ path: join(output, `findings-${engine}-${width}-${look}.png`) });

  if (width === 1280 && look === 'black') {
    for (let index = 0; index < 19; index += 1) {
      await addFinding('boundary-' + index, 'Depth marker ' + index + ' is visible at ebb.');
    }
    const more = frame.locator('.research-home-section[data-section="Findings"]').getByRole('button', { name: 'More facts' });
    await more.waitFor();
    await inline.waitFor({ state: 'detached' });
    await findings.getByRole('button', { name: 'Close discussion', exact: true }).waitFor();
    assert.equal(await writer.evaluate((node, before) => node === before, original), true);
    await press(more);
    await inline.waitFor();
    assert.equal(await inline.getAttribute('aria-expanded'), 'true');
    assert.equal(await writer.evaluate((node, before) => node === before, original), true);
    assert.equal(await writer.inputValue(), draft);

    // An earlier saved section can push this one beyond the first overview page.
    for (let index = 1; index <= 4; index += 1) {
      const added = await control({ method: 'wiki_research_sections_add', key: 'early-section-' + index,
        page: seeded.home, section: 'Earlier survey ' + index, words: 'Earlier fieldwork.', at: index, keeper: seeded.keeper });
      assert.equal(added.changed, true);
    }
    await frame.locator('[data-section="Earlier survey 4"]').waitFor();
    assert.equal(await writer.evaluate((node, before) => node === before, original), true);
    assert.equal(await writer.inputValue(), draft);
  }

  assert.deepEqual(pageErrors, []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  console.log(`${engine} ${width} ${look} passed`);
} finally {
  await browser?.close();
  await control({ method: 'stop' }).catch(() => fixture.stdin.end());
  await exit;
  if (errors()) process.stderr.write(errors());
}

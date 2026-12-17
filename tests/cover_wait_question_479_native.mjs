import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', mode] = process.argv.slice(2);
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const linked = mode === 'linked-question';
const linkLabel = 'The bridge is closed. Which route should open?';
const deadline = 'Please choose before noon.';
const link = `[${linkLabel}](https://example.test/routes)`;
const sample = linked ? null : process.env.AIM_479_FIXTURE_DIR;
const question = linked ? linkLabel + ' ' + deadline : sample ? 'Where should it go?' : 'Which platform should open first?';
const ask = sample ? JSON.parse(await readFile(join(sample, 'ask-7975-full.json'), 'utf8')) : null;
const recordedCover = sample ? JSON.parse(await readFile(join(sample, 'day-cover-rev47.json'), 'utf8')).cover : null;
const words = linked ? `The team checked the schedule. **${link} ${deadline}**`
  : ask?.message_body ?? '🧭 The **station team** checked the timetable. ' +
    'The old schedule leaves two platforms open and sends the last train past the transfer. '.repeat(8) + question;
const options = ask?.ask_cover_link.options ?? ['Open platform one', 'Open platform two'];
const strip = '| Slot | Work |\n| --- | --- |\n| Now | Check the transfer |\n| Next | Open the selected platform |';
const chart = recordedCover?.stands ?? execFileSync('/usr/bin/python3', ['-B', '-c', `
from aim_next.release_chart import update_stands
row = dict(release=191, deployed_ms=1800000000000, gap_minutes=14.25, median_10_minutes=11,
           lead_minutes=22, items=[dict(number=200, title='Show the transfer', first_build_ms=None, review_rounds=1)])
print(update_stands('The release chart follows the current question.', dict(version=4, kind='dev_releases',
      gap_cap_minutes=60, lead_cap_minutes=120, releases=[row], projected_at_ms=1800000000000, projected=[])))
`], { encoding: 'utf8' }).trim();
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  if (mode !== 'baseline') browser = await playwright[engine].launch(engine === 'chromium'
    ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const layout of linked ? ['plain'] : ['plain', 'strip', 'chart']) {
    const phone = width === 390, label = `${engine}-${width}-${layout}`, topic = 'cover-question-' + label;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Cover question checks' }] });
    const { message_id: root } = await committed({ method: 'agent_message', source: 'topic', sender: agent, join: true,
      operation_id: topic + '-root', topic_id: topic, body: 'The transfer plan.', divergence_reason: 'New fixture subject.' });
    await committed({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
      operation_id: topic + '-cover', args: { nature: 'Decision', stands: layout === 'chart' ? chart : 'Check the transfer.',
        ...(layout !== 'plain' && { sections: { what: strip } }) } });
    const posted = await committed({ method: 'agent_ask_options', operation_id: topic + '-ask', sender: agent,
      reply_to: root, body: words, options, default: ask?.ask_cover_link.default ?? options[0] });
    const saved = await view('dossier_cover', { message_id: root });
    const wait = saved.cover.waiting.find(item => item.ask_id === posted.message_id);
    if (mode === 'baseline') {
      assert.equal(wait.text.length, 300);
      assert.ok(!wait.text.includes(question));
      console.log(JSON.stringify({ layout, width, previousLength: wait.text.length, missingQuestion: true }));
      continue;
    }
    if (linked) assert.equal(wait.text, words);
    else if (mode === 'baseline-ui') assert.equal(wait.text.length, 300);
    else assert.ok(wait.text.length > 300 && wait.text.endsWith(question), wait);
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: phone ? 'light' : 'dark', reducedMotion: 'reduce' });
    try {
      const page = await context.newPage(), faults = [];
      let phase = 'topic open';
      page.on('pageerror', error => faults.push({ phase, error: error.message }));
      page.setDefaultTimeout(8000);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const card = page.locator(`#messages [data-id="${root}"]`);
      const feed = page.locator(`#messages .reply-stack[data-dossier="${root}"] > .dossier-cover`);
      const field = page.locator(`#reply-${root}-writing-body`);
      const press = node => phone ? node.tap() : node.click();
      if (mode === 'baseline-ui') {
        await feed.locator('.cover-wait').scrollIntoViewIfNeeded();
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        console.log(JSON.stringify({ engine, width, layout, baselineFeed: faults }));
        phase = 'reader open';
        const preview = card.locator(':scope > .message-preview');
        await preview.click();
        if (!await page.locator('#reader[open]').count()) {
          await field.waitFor();
          await preview.click();
        }
        await page.locator('#reader[open] #reader-cover-line').click();
        phase = 'reader initial';
        await page.locator('#reader-cover .cover-wait').scrollIntoViewIfNeeded();
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        console.log(JSON.stringify({ engine, width, layout, faults }));
        continue;
      }
      const expected = [];
      async function check(cover, surface) {
        phase = surface + ' initial';
        if (layout === 'strip') {
          const section = cover.locator('.cover-structured-section').filter({ has: page.locator('.cover-slot-strip') });
          if (!await section.evaluate(node => node.open)) await press(section.locator(':scope > summary'));
        }
        const row = cover.locator(layout === 'strip' ? '.cover-slot-strip .cover-wait' : '.cover-wait');
        const prompt = row.locator('.cover-wait-question');
        await prompt.waitFor();
        assert.equal((await prompt.textContent()).trim(), question);
        assert.equal(await prompt.evaluate(node => getComputedStyle(node).webkitLineClamp), 'none');
        for (const option of options) assert.equal(await row.getByRole('button', { name: new RegExp('^' + option) }).isEnabled(), true);
        const lead = row.locator('.cover-wait-lead');
        const size = () => lead.evaluate(node => ({ client: node.clientHeight, full: node.scrollHeight,
          max: 4 * parseFloat(getComputedStyle(node).lineHeight) }));
        const collapsed = await size();
        assert.ok(collapsed.client <= collapsed.max + 1, collapsed);
        await row.screenshot({ path: join(output, label + '-' + surface + '-closed.png') });
        if (collapsed.full > collapsed.max + 1) {
          for (let repeat = 0; repeat < 2; repeat++) {
            const more = row.getByRole('button', { name: 'More context' });
            await more.waitFor();
            await more.scrollIntoViewIfNeeded();
            assert.equal(await more.evaluate(node => getComputedStyle(node).webkitTapHighlightColor), 'rgba(0, 0, 0, 0)');
            phase = surface + ' expand';
            if (phone) await press(more);
            else await more.press('Enter');
            const less = row.getByRole('button', { name: 'Less context' });
            assert.equal(await less.getAttribute('aria-expanded'), 'true');
            if (phone) {
              assert.equal(await less.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
            } else {
              assert.equal(await less.evaluate(node => getComputedStyle(node).outlineStyle), 'solid');
            }
            assert.ok((await size()).client > collapsed.client);
            if (!repeat) await row.screenshot({ path: join(output, label + '-' + surface + '-open.png') });
            phase = surface + ' collapse';
            await press(less);
            assert.equal((await size()).client, collapsed.client);
          }
        }
        if (layout === 'chart') assert.ok(await cover.evaluate(node => {
          return node.querySelector('.cover-wait').getBoundingClientRect().bottom <
            node.querySelector('.dev-release-charts').getBoundingClientRect().top;
        }));
        phase = surface + ' quote';
        const atomicLink = linked && surface === 'feed';
        const excerpt = linked ? atomicLink ? '**' + link : deadline + '**'
          : surface === 'reader' ? question.slice(question.indexOf(' ') + 1) : question;
        const selectedWords = linked ? atomicLink ? linkLabel : deadline : excerpt;
        await prompt.scrollIntoViewIfNeeded();
        await prompt.evaluate((node, { selectedWords, atomicLink, linked }) => {
          document.activeElement?.blur();
          const text = atomicLink ? node.querySelector('strong span').firstChild
            : linked ? node.querySelector('strong').lastChild : node.firstChild;
          const start = text.data.indexOf(selectedWords), range = document.createRange();
          range.setStart(text, start);
          range.setEnd(text, start + selectedWords.length);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
        }, { selectedWords, atomicLink, linked });
        await page.keyboard.press('Enter');
        await field.waitFor();
        assert.ok((await field.inputValue()).includes('> ' + excerpt), await field.inputValue());
        const start = Array.from(wait.text.slice(0, wait.text.lastIndexOf(excerpt))).length;
        expected.push({ source: { kind: 'cover', id: root, revision: saved.cover_revision, part: 'wait.0' },
          start, end: start + Array.from(excerpt).length, excerpt, section: 'Waiting' });
      }
      await check(feed, 'feed');
      phase = 'reader open';
      await card.locator(':scope > .message-preview').click();
      await page.locator('#reader[open] #reader-cover-line').click();
      const reader = page.locator('#reader-cover > .dossier-cover');
      await check(reader, 'reader');
      const marker = 'The question is visible.';
      await field.press('End');
      await field.pressSequentially(marker);
      assert.ok((await field.inputValue()).includes(marker), 'the reply field holds the typed text');
      const fieldId = await field.getAttribute('id');
      await page.waitForFunction(id => document.getElementById(id)?.closest('.composer')
        ?.querySelector('[data-save]')?.dataset.save === 'saved', fieldId);
      phase = 'send';
      const sent = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'message.send', { timeout: 15000 });
      sent.catch(() => {});
      await press(page.locator(`#reply-${root}-send`));
      const receipt = await (await sent).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      const source = await view('source', { source_ref: { kind: 'message', id: receipt.result.message_id } });
      assert.ok(source.body.includes(marker));
      assert.deepEqual(source.quotes, expected);
      // Release 408 shows this WebKit notice on the phone's plain cover
      // as Feed and Reader first lay it out, before any disclosure can run.
      const baselineNotice = ({ phase, error }) => engine === 'webkit' && phone && layout === 'plain' &&
        ['topic open', 'reader initial'].includes(phase) &&
        error === 'ResizeObserver loop completed with undelivered notifications.';
      assert.deepEqual(faults.filter(fault => !baselineNotice(fault)), []);
      console.log(JSON.stringify({ engine, width, layout, waitLength: wait.text.length, quote: question,
        baselineNotices: faults.length, passed: true }));
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}

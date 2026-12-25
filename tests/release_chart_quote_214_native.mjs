import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
const makeStands = (prefix, title = 'Show tags 🧭', kind = 'history') => execFileSync('/usr/bin/python3', ['-B', '-c', `
from aim_next.release_chart import update_stands
from sys import argv
row = {'release': 191, 'deployed_ms': 1800000000000, 'gap_minutes': 14.25,
       'median_10_minutes': 11, 'lead_minutes': 22, 'items': [
           {'number': 200, 'title': argv[2], 'first_build_ms': None, 'review_rounds': 3}]}
previous = dict(row, release=190, deployed_ms=1799999145000, gap_minutes=12, lead_minutes=18, items=[
    {'number': 199, 'title': 'Fold the rail', 'first_build_ms': None, 'review_rounds': 1}])
chart = dict(version=4, kind='dev_releases', gap_cap_minutes=60, lead_cap_minutes=120,
             releases=[previous, row], projected_at_ms=1800000000000, projected=[])
if argv[3] == 'day':
    from zoneinfo import ZoneInfo
    from unittest.mock import patch
    chart.update(version=6, day=dict(at_ms=1800000000000, items_left=1, shipped_items=2,
        pace_per_hour=4, recent_releases=[[190, 1799999145000, [199]], [191, 1800000000000, [200]]],
        up_next=[dict(number=201, title='Review the saved forecast', wait=None, hold=None)]))
    del chart['projected_at_ms'], chart['projected']
    with patch('aim_next.release_chart._day_zone', return_value=ZoneInfo('America/Chicago')):
        print(update_stands(argv[1], chart))
else:
    print(update_stands(argv[1], chart) + '\\n\\nKeep the **closing prose**.')
`, prefix, title, kind], { encoding: 'utf8' }).trimEnd();

let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, label = width + '-' + colorScheme, topic = 'chart-quote-' + label;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Release chart quote' }] });
    const source = await control({ method: 'agent_message', source: 'topic', sender: 'aim-core', join: true,
      operation_id: topic + '-root', topic_id: topic, body: 'A dossier with a release chart.', addressees: [actor], intent: 'tell',
      divergence_reason: 'Independent release chart quote fixture.' });
    assert.equal(source.status, 'committed', JSON.stringify(source));
    const root = source.result.message_id;
    const opening = '🧭 Check the opening prose. Keep the release measurements below.\n\n| Detail | Reading |\n| --- | --- |\n| Timing | **Measured** |';
    const stands = makeStands(opening);
    const writeCover = async (body, operation_id) => {
      const result = await control({ method: 'stack_act', kind: 'stack.cover', sender: 'aim-core', message_id: root,
        operation_id, args: {
          nature: 'Tracking',
          stands: body,
          sections: { what: '| Slot | Work |\n| --- | --- |\n| Now | Review |\n| Next | Ship |' },
        } });
      assert.equal(result.status, 'committed', JSON.stringify(result));
      return result.result.cover_revision;
    };
    const beforeAsk = await writeCover(stands, topic + '-cover');
    const question = 'Confirm this release?';
    const options = ['Release now', 'Hold'];
    const ask = await control({ method: 'agent_message', source: 'topic', sender: 'aim-core', whole_topic: true,
      operation_id: topic + '-ask', topic_id: topic, body: question, post_args: {
        reply_to: root, reply_without_quote: 'The choice concerns the entire release cover.',
        addressees: [actor], intent: 'ask', go_ahead: false, ask_wait: {
          root_id: root, cover_revision: beforeAsk,
          questions: [{ actor_id: actor, text: question, options, default: options[1], reason: null }],
        },
      } });
    assert.equal(ask.status, 'committed', JSON.stringify(ask));
    const linked = await view('dossier_cover', { message_id: root });
    assert.equal(linked.cover.waiting.find(wait => wait.ask_id === ask.result.message_id)?.can_choose, true);
    const revision = linked.cover_revision;
    const [previousPassage, passage] = stands.split('\nRelease passages\n')[1].split('\n');
    assert.equal(passage, 'Release 191 · Since previous release 14.25 min · Lead time 22 min · Audit: 3 rounds · #200 Show tags 🧭');
    const timeZone = phone ? 'America/New_York' : 'America/Los_Angeles';
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone, timezoneId: timeZone });
    try {
      const page = await context.newPage(), faults = [], quoteReplies = [], reads = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', error => faults.push(error.message));
      page.on('request', request => {
        if (request.url().endsWith('/api/view')) reads.push(request.postDataJSON()?.name);
      });
      await page.goto(origin + '/?topic=' + topic);
      const general = page.locator('#new-message-sheet[open]');
      const dossier = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
      const words = dossier.locator('.cover-stands');
      const [gap, lead] = [words.locator('figure').nth(0), words.locator('figure').nth(1)];
      const point = (plot, release = 191) => plot.locator(`[data-release="${release}"]`);
      const composer = dossier.locator(`#reply-${root}-composer`);
      const field = composer.locator(`#reply-${root}-writing-body`);
      const send = composer.locator(`#reply-${root}-send`);
      await page.locator('body[data-ready=true]').waitFor();
      await point(gap).waitFor();
      const cover = dossier.locator('.dossier-cover');
      assert.equal(await cover.locator('[data-cover-stands-title]').textContent(), '🧭 Check the opening prose.');
      assert.equal((await cover.locator('.cover-stands-body').textContent()).trim(), 'Keep the release measurements below.');
      const expectChoicesAboveChart = async sheet => {
        assert.equal(await sheet.locator('.cover-wait-peek').count(), 0);
        const wait = sheet.locator('.cover-reader-waits .cover-wait');
        await wait.getByText(question, { exact: true }).waitFor();
        for (const option of options) {
          const button = wait.locator(`button.ask-choice-chip[data-option="${option}"]`);
          assert.equal(await button.isVisible(), true);
          assert.equal(await button.isEnabled(), true);
        }
        const beforeChart = await sheet.evaluate(node => {
          const wait = node.querySelector('.cover-reader-waits');
          const chart = node.querySelector('.dev-release-charts');
          return wait.getBoundingClientRect().bottom <= chart.getBoundingClientRect().top;
        });
        assert.equal(beforeChart, true, 'the linked Ask stays above the chart');
      };
      const what = cover.locator('.cover-structured-section');
      await expectChoicesAboveChart(cover);
      await what.locator('summary').click();
      assert.equal(await what.evaluate(section => section.open), false);
      await expectChoicesAboveChart(cover);
      const waiting = cover.locator('.cover-reader-waits .cover-wait');
      await waiting.waitFor();
      const table = words.locator('.md-table-wrap');
      await table.getByText('Measured').waitFor();
      const positions = await cover.evaluate(card => {
        const top = selector => card.querySelector(selector).getBoundingClientRect().top;
        return {
          paragraph: top('.md-p'),
          wait: top('.cover-reader-waits'),
          table: top('.md-table-wrap'),
          chart: top('.dev-release-charts'),
          overflow: getComputedStyle(card).overflowY,
        };
      });
      assert.ok(positions.paragraph < positions.wait && positions.wait < positions.table && positions.table < positions.chart);
      assert.equal(positions.overflow, 'visible');
      await waiting.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, label + '-visible-wait.png') });
      await what.locator('summary').click();
      await expectChoicesAboveChart(cover);
      assert.equal(await what.locator('.cover-slot-wait').count(), 0);
      await what.locator('summary').blur();
      const plot = lead.locator('.release-chart-scroll');
      await plot.evaluate(node => node.scrollIntoView({ block: 'center' }));
      const scrollState = () => plot.evaluate(node => {
        const card = node.closest('.dossier-cover');
        let page = card.parentElement;
        while (page && !/(auto|scroll)/.test(getComputedStyle(page).overflowY)) page = page.parentElement;
        return { page: (page ?? document.scrollingElement).scrollTop, cover: card.scrollTop };
      });
      const before = await scrollState();
      const bounds = await plot.boundingBox();
      const x = Math.round(bounds.x + bounds.width / 2), y = Math.round(bounds.y + bounds.height / 2);
      if (phone && engine === 'chromium') {
        const input = await context.newCDPSession(page);
        try {
          await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          for (const offset of [24, 60, 100, 140]) {
            await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - offset }] });
          }
          await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } finally { await input.detach(); }
      } else if (!phone) {
        await page.mouse.move(x, y);
        await page.mouse.wheel(0, 180);
      }
      let pageScroll = null;
      if (engine === 'chromium' || !phone) {
        await page.waitForFunction(({ selector, before }) => {
          let page = document.querySelector(selector).parentElement;
          while (page && !/(auto|scroll)/.test(getComputedStyle(page).overflowY)) page = page.parentElement;
          return (page ?? document.scrollingElement).scrollTop > before + 30;
        }, { selector: `#messages .reply-stack[data-stack="${root}"] > .dossier-cover`, before: before.page });
        const after = await scrollState();
        assert.equal(after.cover, before.cover);
        pageScroll = after.page - before.page;
      }
      assert.equal(await point(gap).getAttribute('aria-label'), passage);
      assert.equal(await point(lead).getAttribute('aria-label'), passage);
      assert.equal(await point(gap).count(), 1);
      const localTime = await page.evaluate(() => {
        const options = { dateStyle: 'medium', timeStyle: 'short' };
        const local = new Intl.DateTimeFormat(undefined, options).format(1800000000000);
        const utc = new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' }).format(1800000000000);
        return { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, local: 'Live ' + local, utc: 'Live ' + utc };
      });
      assert.equal(localTime.zone, timeZone);
      assert.notEqual(localTime.local, localTime.utc);
      for (const figure of [gap, lead]) {
        assert.equal(await point(figure).getAttribute('aria-description'), localTime.local);
      }
      const checkReadout = async figure => {
        assert.equal(await figure.locator('.chart-readout').textContent(), passage);
        const time = figure.locator('.release-chart-local-time.muted');
        assert.equal(await time.textContent(), localTime.local);
        const bounds = await time.evaluate(element => ({
          selection: getComputedStyle(element).userSelect || getComputedStyle(element).webkitUserSelect,
          passageBottom: element.previousElementSibling.getBoundingClientRect().bottom,
          top: element.getBoundingClientRect().top,
          bottom: element.getBoundingClientRect().bottom,
          quoteTop: element.nextElementSibling.getBoundingClientRect().top,
        }));
        assert.equal(bounds.selection, 'none');
        assert.ok(bounds.passageBottom <= bounds.top);
        if (phone) assert.ok(bounds.bottom <= bounds.quoteTop);
      };

      const sendQuote = async (excerpt, label, { coverWords = stands, coverRevision = revision, quoteWords } = {}) => {
        const stamp = excerpt === passage ? 1800000000000 : excerpt === previousPassage ? 1799999145000 : null;
        const live = stamp === null ? '' : await page.evaluate(stamp => {
          const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(stamp);
          const day = new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(stamp);
          return ` · Live ${time} ${day}`;
        }, stamp);
        const opening = '> ' + (quoteWords ?? excerpt + live) + '\n\n';
        await field.waitFor();
        assert.equal(await field.inputValue(), opening);
        assert.equal(await general.count(), 0);
        await field.press('End');
        await field.pressSequentially(label);
        if (phone) await send.tap();
        else await send.click();
        const card = dossier.locator('.message-card').filter({ hasText: label });
        await card.waitFor();
        let id;
        for (let attempt = 0; attempt < 60 && !id; attempt++) {
          const result = await view('topic_messages', { topic_id: topic, direction: 'before', limit: 50 });
          id = result.items.find(item => item.body?.endsWith(label))?.id;
          if (!id) await page.waitForTimeout(100);
        }
        assert.ok(id, 'the inline reply is committed');
        const saved = await view('source', { source_ref: { kind: 'message', id } });
        const offset = Array.from(coverWords.slice(0, coverWords.indexOf(excerpt))).length;
        assert.equal(saved.reply_to, root);
        assert.equal(saved.body, opening + label);
        assert.deepEqual(saved.quotes, [{ source: { kind: 'cover', id: root, revision: coverRevision, part: 'stands' },
          excerpt, start: offset, end: offset + Array.from(excerpt).length, section: 'Where it stands' }]);
        quoteReplies.push({ id, words: saved.quotes });
      };
      const drag = async (host, text) => {
        const edges = await host.evaluate((element, text) => {
          const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = words.nextNode()) && !node.data.includes(text)) {}
          if (!node) throw Error('Missing passage');
          const index = node.data.indexOf(text);
          return [index, index + text.length].map(offset => {
            const range = document.createRange();
            range.setStart(node, offset); range.collapse(true);
            const box = range.getBoundingClientRect();
            return { x: box.left, y: box.top + box.height / 2 };
          });
        }, text);
        await page.mouse.move(edges[0].x + 1, edges[0].y);
        await page.mouse.down();
        await page.mouse.move(edges[1].x - 1, edges[1].y, { steps: 15 });
        await page.mouse.up();
        assert.equal(await page.evaluate(() => getSelection().toString()), text);
        await page.keyboard.press('Enter');
      };

      if (phone) {
        await point(lead).tap();
        const quote = lead.getByRole('button', { name: 'Quote', exact: true });
        await quote.waitFor();
        await checkReadout(lead);
        await page.screenshot({ path: join(output, label + '-touch-quote.png') });
        await quote.tap();
        await sendQuote(passage, 'Touch preserved this release.');
      } else {
        await point(gap).hover();
        await gap.locator('.chart-readout').filter({ hasText: passage }).waitFor();
        await checkReadout(gap);
        await page.screenshot({ path: join(output, label + '-hover-release.png') });
        await page.keyboard.press('Enter');
        await sendQuote(passage, 'Hover preserved this release.');

        for (const [index, figure] of [gap, lead].entries()) {
          const earlier = point(figure, 190);
          await earlier.click();
          assert.equal(await figure.locator('.chart-readout').textContent(), previousPassage);
          await point(figure).hover();
          assert.equal(await earlier.evaluate(node => node === document.activeElement), true);
          await checkReadout(figure);
          await page.keyboard.press('Enter');
          await sendQuote(passage, `Plot ${index + 1} quoted the hovered release over the focused release.`);
        }

        await point(gap, 190).focus();
        await point(lead).hover();
        assert.equal(await point(gap, 190).evaluate(node => node === document.activeElement), true);
        await page.keyboard.press('Enter');
        await sendQuote(passage, 'Return quoted the hovered plot over the other focused plot.');

        const summary = cover.locator('.cover-structured-section > summary').first();
        await summary.focus();
        await point(lead).hover();
        assert.equal(await summary.evaluate(node => node === document.activeElement), true);
        await page.keyboard.press('Enter');
        await sendQuote(passage, 'Return quoted the hovered plot while the cover heading kept focus.');

        await page.mouse.move(2, 2);
        await point(gap, 190).focus();
        assert.equal(await gap.locator('.chart-readout').textContent(), previousPassage);
        await page.keyboard.press('Enter');
        await sendQuote(previousPassage, 'Keyboard focus preserved this release.');

        await point(lead).click();
        const readout = lead.locator('.chart-readout');
        await readout.scrollIntoViewIfNeeded();
        await drag(readout, 'Lead time 22 min');
        await sendQuote('Lead time 22 min', 'Selection preserved release detail.');

        const closing = words.getByText('closing prose', { exact: true });
        await closing.scrollIntoViewIfNeeded();
        await closing.evaluate(element => {
          document.activeElement?.blur();
          const range = document.createRange();
          const words = element.firstChild;
          range.setStart(words, 0);
          range.setEnd(words, words.data.length);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
        });
        await page.keyboard.press('Enter');
        await sendQuote('**closing prose**', 'Selection preserved the surrounding prose.');
      }

      const next = await writeCover(makeStands('The chart was refreshed.', 'Updated item wording'), topic + '-refresh');
      assert.equal(next, revision + 1);
      await words.filter({ hasText: 'The chart was refreshed.' }).waitFor();
      await expectChoicesAboveChart(cover);
      assert.match(await point(gap).getAttribute('aria-label'), /Updated item wording/);
      for (const reply of quoteReplies) {
        const historical = await view('source', { source_ref: { kind: 'message', id: reply.id } });
        assert.deepEqual(historical.quotes, reply.words);
      }
      const day = makeStands('The saved day forecast.', 'Updated item wording', 'day');
      const dayRevision = await writeCover(day, topic + '-day-forecast');
      const forecast = words.locator('.release-day-row').first();
      await forecast.waitFor();
      await forecast.focus();
      await page.keyboard.press('Enter');
      await field.waitFor();
      const forecastPassage = day.split('\nDay forecast passages\n')[1].split('\n')[1];
      const timeZoneText = await page.evaluate(() => new Intl.DateTimeFormat('en-US',
        { timeZone: 'America/Chicago', timeZoneName: 'short' }).formatToParts(1800000000000)
        .find(part => part.type === 'timeZoneName').value);
      await page.screenshot({ path: join(output, label + '-forecast-quote.png') });
      await sendQuote(forecastPassage, 'The saved day forecast stays quotable.', {
        coverWords: day, coverRevision: dayRevision,
        quoteWords: forecastPassage.replace(' (forecast at ', ` ${timeZoneText} (forecast at `)
          .replace(/\)$/, ` ${timeZoneText})`),
      });
      const oldFormat = stands.replace(/\nRelease passages(?:\nRelease [^\n]*)+/, '');
      await writeCover(oldFormat, topic + '-legacy');
      await words.filter({ hasText: 'Check the opening prose.' }).waitFor();
      assert.match(await point(gap).getAttribute('aria-label'), /Release 191.*Lead time 22 min/);
      assert.equal(await words.locator('.release-chart-local-time').count(), 0);
      assert.equal(await words.getByRole('button', { name: 'Quote', exact: true }).count(), 0);
      const readerPage = await context.newPage();
      readerPage.on('pageerror', error => faults.push(error.message));
      await readerPage.goto(origin + '/?topic=' + topic + '&message=' + root);
      await readerPage.locator('#reader[open] #reader-cover-line').click();
      const readerCover = readerPage.locator('#reader-cover > .dossier-cover');
      await expectChoicesAboveChart(readerCover);
      const readerWhat = readerCover.locator('.cover-structured-section');
      await readerWhat.locator('summary').click();
      await expectChoicesAboveChart(readerCover);
      await writeCover(stands, topic + '-reader-quote');
      const readerBar = readerCover.locator('figure').first().locator('[data-release="191"][aria-description^="Live "]');
      await readerBar.waitFor();
      await readerBar.focus();
      assert.equal(await readerBar.evaluate(node => node === document.activeElement), true);
      await readerPage.keyboard.press('Enter');
      await readerPage.locator('#reader[open]').waitFor({ state: 'hidden' });
      const readerReply = readerPage.locator(`#reply-${root}-writing-body`);
      await readerReply.waitFor();
      const readerQuote = await readerReply.inputValue();
      assert.ok(readerQuote.startsWith('> ' + passage + ' · Live '));
      assert.match(readerQuote, / · Live [^\n]+\n\n$/);
      assert.equal(reads.includes('releases'), false);
      assert.deepEqual(faults, []);
      report.cases.push({ width, colorScheme, timeZone, localTime: localTime.local, pageScroll, quoteReplies });
      console.log('PASS', engine, label);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'chart-quotes.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.cases.length, 4);
assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');

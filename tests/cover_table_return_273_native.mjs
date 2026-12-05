import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, only, width = '1280', colorScheme = 'light'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const sourceRow = '| Radar 📡 | [**Working**](#station-evidence) |';
const stands = ['## Fixes and progress', '', '| Station | Status |', '| --- | --- |', sourceRow,
  '', '### Station evidence', '', 'The station reading.',
  '', '## Schedule', '', 'Read the [station notes](https://example.test/stations).'].join('\n');
const build = pencilBuild(['cover-quote-selection.mjs', 'dossier-cover.mjs', 'stack-look.css']);
const report = [];
const committed = async args => {
  const result = await control(args);
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return result.result;
};

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'cover-table-return-273';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field stations' }] });
  await committed({ method: 'agent_message', sender: agent, join: true, source: 'topic', topic_id: topic,
    operation_id: 'join-cover-table', body: 'Track the station updates.', divergence_reason: 'Set up the station topic.' });
  for (const [name, engine, executablePath] of [
    ['webkit', webkit, process.env.AIM_WEBKIT], ['chromium', chromium, process.env.AIM_CHROME],
  ]) {
    if (only && name !== only) continue;
    const post = (use, sender, body, extra) => committed({ method: 'agent_message', topic_id: topic, source: 'topic',
      operation_id: `${name}-${use}`, sender, body, read: true, ...extra });
    const root = (await post('root', actor, 'Review the station status.')).message_id;
    const reply = (await post('reply', agent, 'Status table is ready.', { reply_to: root, reply_without_quote: 'Answer the station request.' })).message_id;
    const act = (use, kind, args) => committed({ method: 'stack_act', sender: agent, message_id: root,
      operation_id: `${name}-${use}`, kind: 'stack.' + kind, args });
    const initial = await act('birth', 'birth', { reply_id: reply, nature: 'Feature', stands, done_when: 'The station is reported.' });
    const browser = await engine.launch({ executablePath });
    const context = await browser.newContext({ viewport: { width: Number(width), height: 900 }, colorScheme, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const served = await verifyPencilBuild(page, build);
      const cover = page.locator(`#messages > [data-stack="${root}"] .dossier-cover`);
      const section = cover.locator('details.cover-section').filter({ has: page.getByText('Fixes and progress', { exact: true }) });
      const heading = section.locator(':scope > summary');
      const other = cover.locator('summary').filter({ hasText: 'Schedule' });
      const cell = section.getByText('Radar 📡', { exact: true });
      const sourceRowNode = section.locator('tbody tr:not(.cover-evidence-row)');
      const lit = () => sourceRowNode.evaluate(node => node.classList.contains('light-table-row'));
      const inReply = page.locator(`#reply-${root}-writing-body`);
      const open = () => section.evaluate(node => node.open);
      const focusPage = () => page.evaluate(() => document.activeElement.blur());
      async function hoverRow() {
        await heading.hover();
        await cell.scrollIntoViewIfNeeded();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await cell.hover();
      }

      await section.waitFor();
      await heading.focus();
      await hoverRow();
      assert.equal(await heading.evaluate(node => node === document.activeElement), true);
      assert.equal(await lit(), true, 'the pointer lights the authored row under its own focused summary');
      await page.screenshot({ path: join(output, `${name}-lit-row.png`) });
      await page.keyboard.press('Enter');
      assert.equal(await open(), true, 'Return on the lit row keeps its own disclosure open');
      await inReply.waitFor();
      assert.equal(await inReply.inputValue(), '> ' + sourceRow + '\n\n');
      assert.equal(await inReply.evaluate(node => node === document.activeElement), true);
      const composer = page.locator(`#reply-${root}-composer`);
      assert.equal(await composer.locator('.cover-quote-attribution').textContent(), 'From the cover · Fixes and progress');
      await page.screenshot({ path: join(output, `${name}-row-reply.png`) });
      const replyWords = `Station verified in ${name}.`;
      await inReply.press('Control+End').catch(() => {});
      await inReply.pressSequentially(replyWords);
      await composer.locator(`#reply-${root}-send`).click();
      let sent;
      for (let attempt = 0; attempt < 40 && !sent; ++attempt) {
        const feed = await control({ method: 'agent_view', actor, name: 'topic_messages', args: { topic_id: topic } });
        sent = feed.items.find(item => item.body?.includes(replyWords));
        if (!sent) await page.waitForTimeout(100);
      }
      assert.equal(sent?.reply_to, root);
      const message = await control({ method: 'agent_view', actor, name: 'source', args: { source_ref: { kind: 'message', id: sent.id } } });
      const start = Array.from(stands.slice(0, stands.indexOf(sourceRow))).length;
      assert.deepEqual(message.quotes, [{ source: { kind: 'cover', id: root, revision: initial.cover_revision, part: 'stands' },
        start, end: start + Array.from(sourceRow).length, excerpt: sourceRow, section: 'Fixes and progress' }]);
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      await section.waitFor();

      await sourceRowNode.evaluate(row => {
        const first = row.cells[0].querySelector('.md-cell').firstChild;
        const last = row.querySelector('.cover-evidence-toggle strong').firstChild;
        const range = document.createRange();
        range.setStart(first, 0);
        range.setEnd(last, last.data.length);
        const selection = document.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
      await page.keyboard.press('Enter');
      await inReply.waitFor();
      assert.equal(await inReply.inputValue(), '> ' + sourceRow + '\n\n',
        'selecting the full row quotes its authored evidence link');
      await inReply.fill('');
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      await section.waitFor();

      await focusPage(); await hoverRow();
      assert.equal(await lit(), true, 'a row lights with page focus');
      await heading.focus();
      assert.equal(await lit(), false, 'focus moving to the heading clears the lit row');
      await hoverRow();
      assert.equal(await lit(), true);
      await page.keyboard.press('Tab');
      assert.equal(await lit(), false, 'keyboard navigation clears the lit row');
      await page.keyboard.press('Shift+Tab');
      assert.equal(await heading.evaluate(node => node === document.activeElement), true);
      await page.keyboard.press('Enter');
      assert.equal(await open(), false);
      await page.keyboard.press('Enter');
      assert.equal(await open(), true);

      await other.focus(); await hoverRow();
      assert.equal(await lit(), false, 'an unrelated disclosure owns Return');
      const wasOpen = await other.evaluate(node => node.parentElement.open);
      await page.keyboard.press('Enter');
      assert.equal(await other.evaluate(node => node.parentElement.open), !wasOpen);
      if (wasOpen) await page.keyboard.press('Enter');
      const link = cover.getByRole('link', { name: 'station notes' });
      await link.focus();
      await link.evaluate(node => node.addEventListener('click', event => {
        event.preventDefault(); node.dataset.activated = 'yes';
      }, { once: true }));
      await hoverRow();
      assert.equal(await lit(), false, 'the link owns Return');
      await page.keyboard.press('Enter');
      assert.equal(await link.getAttribute('data-activated'), 'yes');

      await focusPage(); await hoverRow();
      assert.equal(await lit(), true);
      const next = await act('revise', 'cover', { stands: stands.replace('**Working**', '**Ready**') });
      await section.getByText('Ready', { exact: true }).waitFor();
      assert.equal(await cover.getAttribute('data-cover-quote-revision'), String(next.cover_revision));
      assert.equal(await lit(), false, 'replacing the cover clears the old row light');
      await hoverRow();
      assert.equal(await lit(), true);
      await section.evaluate(node => { node.open = false; });
      await section.locator('tbody tr.light-table-row').waitFor({ state: 'detached' });
      await page.keyboard.press('Enter');
      assert.equal(await open(), false);
      assert.equal(await inReply.isVisible(), false, 'a revision or collapse cannot quote stale words');
      if (await page.locator('#new-message-sheet[open]').count()) await page.keyboard.press('Escape');
      await heading.press('Enter');
      assert.equal(await open(), true);
      await focusPage(); await hoverRow();
      assert.equal(await lit(), true);
      await page.keyboard.press('Enter');
      const after = '> ' + sourceRow.replace('**Working**', '**Ready**') + '\n\n';
      await page.waitForFunction(({ id, after }) => document.getElementById(id)?.value === after,
        { id: `reply-${root}-writing-body`, after });

      await inReply.fill('Keep typing');
      await hoverRow();
      assert.equal(await lit(), false, 'the writing field owns Return');
      await page.keyboard.press('Enter');
      assert.equal(await inReply.inputValue(), 'Keep typing\n');
      report.push({ engine: name, version: browser.version(), width: Number(width), colorScheme, served,
        nativeCases: ['own heading', 'exact committed quote', 'keyboard focus', 'unrelated heading', 'link', 'writing', 'revision and collapse', 'page focus'] });
    } catch (error) {
      const page = context.pages()[0];
      if (page) await page.screenshot({ path: join(output, `${name}-failure.png`) }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}

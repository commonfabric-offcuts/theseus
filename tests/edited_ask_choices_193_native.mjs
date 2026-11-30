import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const browsers = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['ask-choice-controls.mjs', 'dossier-cover.mjs', 'stack-look.css']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  const question = 'Which session should the workshop group use?';
  const options = ['Keep the morning session', 'Move it to Friday afternoon'];
  const source = id => api.view('source', { source_ref: { kind: 'message', id } });

  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, label = width + '-' + colorScheme;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone });
    const reportCase = { label, surfaces: [] };
    try {
      for (const legacy of [false, true]) {
        const name = legacy ? 'blocked' : 'edited', topic = `ask193-${name}-${label}`;
        await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop decisions' }] });
        const posted = await control({ method: 'agent_message', operation_id: topic + '-ask', topic_id: topic,
          join: true, whole_topic: true, read: true, body: question,
          post_args: { addressees: [facts.actor], intent: 'ask', go_ahead: false,
            divergence_reason: 'The workshop needs its schedule.',
            ask_wait: { root_id: null, cover_revision: 0, questions: [
              { actor_id: facts.actor, text: question, options, default: options[0], reason: null },
            ] } } });
        assert.equal(posted.status, 'committed', JSON.stringify(posted));
        const ask = posted.result.message_id;
        const corrected = question + ' Please confirm before Thursday.';
        const edit = () => control({ method: 'agent_edit', sender: posted.result.author_id ?? 'fixture-notebook-agent',
          operation_id: topic + '-edit', message_id: ask, body: corrected, legacy_ask_revision: legacy });
        if (legacy) assert.equal((await edit()).status, 'committed');

        const page = await context.newPage();
        try {
          page.setDefaultTimeout(10000);
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          const press = option => phone ? option.tap() : option.click();
          await page.goto(facts.origin + '/?topic=' + topic);
          await page.locator('body[data-ready=true]').waitFor();
          const served = await verifyPencilBuild(page, build);
          const card = page.locator(`#messages .message-card[data-id="${ask}"]`);
          const row = card.locator('.message-ask-choices').getByRole('group', { name: question, includeHidden: true });
          const cover = page.locator('#messages .dossier-cover .cover-wait').getByRole('group', { name: question });
          const blockedReason = 'Edited after asking. Reply in words.';
          const expand = async target => {
            await target.waitFor({ state: 'attached' });
            if (!await target.isVisible()) await press(card.locator('.stack-head .stack-who'));
            await target.waitFor();
          };
          const screenshot = join(out, `${label}-${name}.png`);
          if (!legacy) {
            const option = row.getByRole('button', { name: options[1], exact: true });
            await expand(option);
            assert.equal((await edit()).status, 'committed');
            await card.locator('.message-preview').filter({ hasText: 'Please confirm before Thursday.' }).waitFor({ state: 'attached' });
            await expand(option);
            await cover.getByRole('button', { name: options[1], exact: true }).waitFor();
            assert.equal(await cover.getByText(blockedReason, { exact: true }).count(), 0);
            const current = (await source(ask)).question.choice_rows[0];
            assert.equal(current.revision, 2);
            assert.equal(current.can_choose, true);
            await page.screenshot({ path: screenshot, animations: 'disabled' });
            const chosen = page.waitForResponse(response => {
              if (!response.url().endsWith('/api/command')) return false;
              const request = response.request().postDataJSON();
              return request.kind === 'message.choose' && request.target.message_id === ask;
            });
            await press(option);
            const response = await chosen, receipt = await response.json();
            assert.equal(response.request().postDataJSON().expected.message_revision, 2);
            assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
            assert.equal(receipt.result.choice.option, options[1]);
            assert.equal((await source(receipt.result.choice.reply_id)).reply_to, ask);
          } else {
            await expand(row.getByText(blockedReason, { exact: true }));
            await cover.waitFor();
            for (const surface of [row, cover]) {
              assert.equal(await surface.getByText(blockedReason, { exact: true }).count(), 1);
              const choices = surface.locator('span.ask-choice-chip[aria-disabled=true]');
              assert.equal(await choices.count(), options.length);
              assert.equal(await surface.getByRole('button', { name: options[1], exact: true }).count(), 0);
              for (const option of await choices.all()) {
                const style = await option.evaluate(element => {
                  const css = getComputedStyle(element);
                  return { cursor: css.cursor, border: css.borderTopWidth, fill: css.backgroundColor };
                });
                assert.deepEqual(style, { cursor: 'default', border: '0px', fill: 'rgba(0, 0, 0, 0)' });
              }
            }
            await page.screenshot({ path: screenshot, animations: 'disabled' });
            await press(cover.getByRole('button', { name: 'Other…', exact: true }));
            const reader = page.locator('#reader[open]');
            await reader.locator('#source-body').filter({ hasText: 'Please confirm before Thursday.' }).waitFor();
            await reader.locator('textarea').first().waitFor();
          }
          assert.deepEqual(errors, []);
          reportCase.surfaces.push({ name, screenshot, served });
        } finally { await page.close(); }
      }
      report.cases.push(reportCase);
      console.log('PASS', label);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.deepEqual(report.fixture, { code: 0, signal: null });

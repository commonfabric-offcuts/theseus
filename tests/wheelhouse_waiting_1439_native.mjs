// From the checkout to test, run this script with OUTPUT and chromium or webkit.
// The same script can run against a clean base so both sides use identical asks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['wheelhouse.mjs', 'wheelhouse.css', 'for-you-row.mjs', 'message-format.mjs']);
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [], failures = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const commit = async args => {
    const reply = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(reply.status, 'committed', JSON.stringify(reply));
    return reply.result;
  };
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  const title = 'Can you give ten minutes to review the revised trail map before we print it?';
  const route = 'https://example.test/map';
  const cut = 'The bridge and west lookout have reopened. We need a local contact for the visitor guide ' +
    'and a backup for the weekend. If the ranger station is closed, which number should we print on the map? ' +
    'The current directory is available at https://example.test/contact/north/ranger-station';
  assert.equal(cut.length, 280);
  const topics = [title, 'Ranger station', 'Trail hours', 'Map source'].map((title, n) =>
    ({ id: 'trail-' + n, title, participants: [agent] }));
  for (const seed of await control({ method: 'navigation_topics', topics })) assert.equal(seed.status, 'committed');
  const ask = async (n, text, options = [], goAhead = false) => {
    const { message_id } = await commit({ method: 'agent_message', topic_id: topics[n].id, sender: agent,
      body: text, read: true, whole_topic: true, post_args: { intent: 'ask', addressees: [actor],
        divergence_reason: 'A separate trail decision.', go_ahead: goAhead,
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text, options,
          default: options[0] ?? null, reason: options.length ? null : 'The ranger needs your own wording.' }] } } });
    return message_id;
  };
  const boundary = await ask(3, cut, ['Station', 'Gate']);
  const choice = await ask(0, '**' + title + '**', ['Today', 'Tomorrow']);
  const permission = await ask(1, '**Send** the *updated* `map.pdf` to [the rangers](' + route + ')?', [], true);
  // An edited permission keeps an Open action without a valid answer fence.
  const open = await ask(2, 'May I update the hours?', [], true);
  await commit({ method: 'agent_edit', sender: agent, message_id: open, body: 'What are the **new hours**?' });
  let revision = 0;
  const update = async () => {
    const headline = 'Trail map edition ' + (revision + 1) + ' is ready for review.';
    await commit({ method: 'agent_outcome_pulse', sender: agent, revision, args: { headline, moves: [] } });
    revision++;
    return headline;
  };
  await update();
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390, key = width + '-' + look;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 1000 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    await context.route(route, request => request.fulfill({ contentType: 'text/plain', body: 'Trail map' }));
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => failures.push(key + ' ' + error.message));
    await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    const press = el => phone ? el.tap() : el.click();
    const card = page.locator('#outcome-wheelhouse .wheelhouse');
    const row = id => card.locator('.wh-wait[data-ask="' + id + '"]');
    const today = row(choice).locator('button[data-option="Today"]');
    const yes = row(permission).locator('button[data-answer="yes"]');
    const jump = row(open).locator('.wh-open');
    const link = row(permission).locator('.wh-question a.for-you-link');
    const check = (ok, why) => { if (!ok) failures.push(key + ' ' + why); };
    try {
      await page.goto(origin + '/?workspace=w1');
      await today.waitFor();
      await yes.waitFor();
      await jump.waitFor();
      await verifyPencilBuild(page, build);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const close = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await close.isVisible()) await press(close);
      await page.evaluate(() => document.fonts.ready);
      const waits = card.locator('.wh-waits');
      await waits.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await waits.screenshot({ path: join(out, key + '-rows.png') });
      await page.screenshot({ path: join(out, key + '.png') });
      const measure = id => row(id).locator('.wh-question').evaluate(el => {
        const detail = el.querySelector('.wh-detail');
        return { text: el.textContent, detail: detail.textContent,
          strong: el.querySelector('strong')?.textContent, em: el.querySelector('em')?.textContent,
          code: el.querySelector('code')?.textContent, links: [...el.querySelectorAll('a:not(.wh-ask, .wh-topic-link)')].map(a => a.href) };
      });
      const [bold, mixed, hours, clipped] = await Promise.all([choice, permission, open, boundary].map(measure));
      results.push({ key, bold, mixed, hours, clipped });
      check(bold.strong === title && bold.detail.startsWith('asked by ') && bold.text === title + bold.detail, 'duplicate title or markers');
      check(mixed.strong === 'Send' && mixed.em === 'updated' && mixed.code === 'map.pdf' &&
        mixed.detail.startsWith('Ranger station · ') && mixed.links.length === 1 && mixed.links[0] === route &&
        mixed.text === 'Send the updated map.pdf to the rangers?' + mixed.detail, 'inline formatting');
      check(hours.strong === 'new hours' && !clipped.links.length && clipped.text.startsWith(cut), 'open or clipped link');
      check(await row(choice).locator('.ask-choice-group').getAttribute('aria-label') === title &&
        await row(permission).locator('.cover-answers').getAttribute('aria-label') === 'Send the updated map.pdf to the rangers?', 'answer labels');
      check(await waits.locator('.wh-question [title], .wh-question[title], :is(button,a) :is(button,a)').count() === 0, 'nested control or tooltip');
      check(await waits.evaluate(el => [el, ...el.querySelectorAll('.wh-wait,.wh-question')].every(node =>
        node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth + 1)), 'overflow');
      const refocus = async el => {
        await el.focus();
        const headline = await update();
        await card.locator('.wh-headline').filter({ hasText: headline }).waitFor();
        check(await el.evaluate(node => node === document.activeElement), 'lost focus on ' + await el.textContent());
      };
      await refocus(today);
      if (await link.count()) {
        assert.equal(await link.getAttribute('target'), '_blank');
        assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
        await refocus(link);
        const before = page.url();
        const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 6000 }), press(link)]);
        await tab.waitForURL(route);
        assert.equal(await tab.evaluate(() => window.opener), null);
        await tab.close();
        assert.equal(page.url(), before);
        assert.ok(await yes.isVisible());
      }
      if (look === 'black') {
        await press(row(choice).getByRole('button', { name: 'Reply…', exact: true }));
        await page.waitForURL(url => url.searchParams.get('topic') === topics[0].id);
      } else if (!phone) {
        await press(jump);
        await page.waitForURL(url => url.searchParams.get('topic') === topics[2].id);
      } else {
        await press(today);
        await row(choice).waitFor({ state: 'detached' });
        await press(yes);
        await row(permission).waitFor({ state: 'detached' });
        assert.equal(await card.locator('.wh-wait').count(), 2);
      }
      console.log(engine, key, 'answers and navigation complete');
    } catch (error) {
      await page.screenshot({ path: join(out, key + '-error.png') });
      throw error;
    } finally { await context.close(); }
  }
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'measurements.json'), JSON.stringify({ results, failures }, null, 2));
  assert.equal((await exit).code, 0, errors());
}

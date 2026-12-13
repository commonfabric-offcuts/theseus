import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', variants = '.'] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const phone = width === 390, variant = `${width}-${colorScheme}`;
    if (!new RegExp(variants).test(variant)) continue;
    const topic = 'dossier-star-' + variant;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop notes' }] });
    let serial = 0;
    const commit = async request => {
      const receipt = await control({ ...request, operation_id: topic + '-' + ++serial });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = async (body, parent) => (await commit({
      method: 'agent_message', topic_id: topic, sender: agent, join: true, source: 'topic',
      body, addressees: [actor], read: true, ...(parent
        ? { reply_to: parent, reply_without_quote: 'More workshop details.' }
        : { divergence_reason: 'Independent workshop note.' }),
    })).message_id;
    let older = null, separate = null;
    if (variant === '1280-light') {
      separate = await post('Earlier workshop supplies.');
      older = await post('Bring the folded table.', separate);
      await commit({ method: 'stack_act', sender: actor, kind: 'message.star', message_id: older, args: { starred: true } });
      await post('The workshop supply list is posted.', separate);
      await post('The supplies have arrived.', separate);
    }
    const root = await post('Instructions for the workshop.');
    const reply = await post('The agenda is at the entrance.', root);
    await post('The room opens at ten.', root);
    await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
      args: { nature: 'Build', stands: 'Workshop plans' } });

    const context = await browser.newContext({ viewport: { width, height: 850 },
      colorScheme, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage(), writes = [], problems = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', error => problems.push(error.message));
      page.on('request', request => {
        if (request.url().endsWith('/api/command') && request.postDataJSON()?.kind === 'message.star') writes.push(request.postDataJSON());
      });
      const press = locator => phone ? locator.tap() : locator.click();
      const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
      const dossier = page.locator(`#messages .reply-stack[data-dossier="${root}"]`);
      const star = dossier.locator('.stack-star:visible');
      const record = dossier.locator(':scope > .stack-record-toggle:visible');
      const go = origin + '/?topic=' + topic;
      const focus = async id => {
        try { await page.waitForFunction(id => document.activeElement?.dataset.id === id, id); }
        catch (error) {
          console.error(await page.evaluate(() => ({
            active: document.activeElement?.outerHTML.slice(0, 240),
            status: document.querySelector('#app-status')?.textContent,
          })));
          throw error;
        }
        assert.equal(await card(id).locator(':scope > .message-preview').isVisible(), true);
        assert.equal(await card(id).evaluate(node => node.classList.contains('waiting-landing')), true);
        assert.equal(await card(id).evaluate(node => {
          const box = node.getBoundingClientRect();
          return box.top < innerHeight && box.bottom > 0;
        }), true);
      };
      const label = words => page.waitForFunction(({ root, words }) =>
        [...document.querySelectorAll(`#messages .reply-stack[data-dossier="${root}"] .stack-star`)]
          .some(node => node.getAttribute('aria-label') === words), { root, words });
      await page.goto(go);
      await page.locator('body[data-ready=true]').waitFor();
      if (older) {
        const oldStar = page.locator(`#messages .reply-stack[data-dossier="${separate}"] .stack-star:visible`);
        await oldStar.waitFor();
        assert.equal(await card(older).count(), 0, 'the projected star initially names an unloaded reply');
        assert.equal(await oldStar.getAttribute('aria-label'), 'Go to starred message');
        await press(oldStar);
        await focus(older);
        assert.equal(writes.length, 0, 'jumping to a star never writes a star act');
      }
      await star.waitFor();
      assert.equal(await star.getAttribute('aria-label'), 'Star this dossier');
      assert.equal(await star.getAttribute('aria-pressed'), null);
      const committed = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'message.star');
      await star.press('Space');
      assert.equal((await (await committed).json()).status, 'committed');
      await label('Go to starred message');
      await star.press('Enter');
      await focus(root);
      await commit({ method: 'stack_act', sender: actor, kind: 'message.star', message_id: reply, args: { starred: true } });
      await label('Go to starred message (2 of 2)');
      assert.equal(await star.innerText(), '★\uFE0E 2');
      assert.equal(await star.count(), 1);
      await dossier.screenshot({ path: join(out, variant + '-two-stars.png') });
      await press(star);
      await focus(reply);
      await label('Go to starred message (1 of 2)');
      await press(star);
      await focus(root);
      await press(card(root).locator(':scope > .message-author .card-star'));
      await label('Go to starred message');
      assert.equal(await star.innerText(), '★\uFE0E');
      if (!await record.isVisible()) await press(dossier.locator(':scope > .stack-toggle'));
      assert.equal(await record.getAttribute('aria-expanded'), 'false');
      await press(star);
      await focus(reply);
      assert.equal(await record.getAttribute('aria-expanded'), 'true');
      await dossier.screenshot({ path: join(out, variant + '-record.png') });
      await press(card(reply).locator(':scope > .message-author .card-star'));
      await label('Star this dossier');
      assert.deepEqual(writes.map(write => [write.target.message_id, write.args.starred]),
        [[root, true], [root, false], [reply, false]]);
      assert.deepEqual(problems, []);
      results.push({ variant, unloaded: Boolean(older), focusCycle: [root, reply, root], writes: writes.length });
      console.log(variant);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  await writeFile(join(out, 'observations.json'), JSON.stringify(results, null, 2) + '\n');
}

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['stack-feed.mjs', 'reply-stacks.mjs', 'aim.css', 'stack-look.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const layouts = [];
let browser;
try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch }, steady_dossier_order } =
    await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const setting = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: '1723-enable', kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: steady_dossier_order.revision, authority: { authority_id, authority_epoch } },
  }) })).json();
  assert.equal(setting.status, 'committed', JSON.stringify(setting));
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME_FOR_TESTING } : {});
  for (const width of [1280, 390]) {
    const topic = 'workshop-' + width;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Community workshop', participants: [agent] }] });
    let serial = 0;
    async function commit(request) {
      const receipt = await control({ ...request, operation_id: topic + '-' + ++serial });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    }
    async function ask(body, question) {
      const options = ['Saturday', 'Sunday'];
      const { message_id } = await commit({ method: 'agent_message', sender: agent, topic_id: topic,
        whole_topic: true, read: true, body, post_args: { addressees: [actor], intent: 'ask',
          divergence_reason: 'A separate scheduling decision.', go_ahead: false,
          ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: question,
            options, default: options[0], reason: null }] } } });
      return message_id;
    }
    const single = await ask('Workshop dates', 'Which day should we hold the workshop?');
    const multi = await ask('Rehearsal dates', 'Which day should we run the rehearsal?');
    const { message_id: later } = await commit({ method: 'agent_message', sender: agent, topic_id: topic,
      whole_topic: true, read: true, body: 'The studio is available both afternoons.', post_args: { addressees: [actor],
        intent: 'tell', reply_to: multi, reply_without_quote: 'The studio confirmed the same hours for both rehearsal dates, so either day will work.' } });
    const { message_id: plain } = await commit({ method: 'agent_message', sender: 'fixture-other-person', join: true, topic_id: topic,
      whole_topic: true, read: true, body: 'Who should collect the keys?', post_args: { addressees: [actor],
        intent: 'ask', divergence_reason: 'A separate question about keys.' } });
    const keyReply = async body => (await commit({ method: 'agent_message', sender: agent, topic_id: topic,
      whole_topic: true, read: true, body, post_args: { addressees: [actor], intent: 'tell', reply_to: plain,
        reply_without_quote: 'The caretaker has a spare set.' } })).message_id;
    const adjacent = await keyReply('I can collect the keys.');
    const repeated = await keyReply('I will return them on Monday.');
    const mark = marked => control({ method: 'mark', operation_id: topic + '-mark-' + ++serial, message_ids: [later], marked });
    await mark(true);
    const page = await browser.newPage({ viewport: { width, height: 880 }, hasTouch: width === 390, reducedMotion: 'reduce' });
    const failures = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => failures.push(error.message));
    const section = id => page.locator('#messages > [data-center-dossier][data-stack="' + id + '"]:visible');
    const card = (id, message = id) => section(id).locator('.message-card[data-id="' + message + '"]:visible');
    const toggle = id => section(id).locator(':scope > .stack-toggle');
    const cover = id => section(id).locator(':scope > .dossier-cover');
    const press = target => width === 390 ? target.tap() : target.click();
    async function select(id) {
      const dock = page.locator(width === 390 ? '#open-dossiers-popup' : '#things .things-sec[data-key=dossiers]');
      if (width === 390) await press(page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first());
      else if (!await dock.locator('button[data-open-dossier]:visible').count()) await press(dock.locator('.things-disclosure'));
      await press(dock.locator('button[data-open-dossier="' + id + '"]:visible'));
      await section(id).waitFor();
    }
    async function snap(name) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.screenshot({ path: join(out, width + '-' + name + '.png') });
    }
    try {
      await page.goto(origin + '/?' + new URLSearchParams({ topic, message: single, land: 'dossier' }));
      await page.locator('body[data-ready=true]').waitFor();
      await cover(single).getByRole('button', { name: 'Sunday', exact: true }).waitFor();
      await snap('single');
      const served = await verifyPencilBuild(page, build);
      await writeFile(join(out, width + '-served.json'), JSON.stringify(served, null, 2));
      assert.equal(await card(single).count(), 0, 'the single Ask is on the cover only');
      assert.equal(await section(single).getByRole('button', { name: 'Sunday', exact: true }).count(), 1);
      assert.equal(await toggle(single).getAttribute('aria-expanded'), 'false');
      await press(toggle(single));
      await card(single).waitFor();
      await snap('expanded');
      await select(multi);
      await card(multi, later).locator('.unread-mark').waitFor();
      assert.equal(await card(multi).count(), 0);
      // The card keeps a separate decorative arrow so selecting words still maps to the source.
      const reply = card(multi, later);
      const arrow = reply.locator('.message-preview > .reply-basis-mark');
      await arrow.waitFor();
      await snap('unread');
      const layout = await arrow.evaluate(mark => {
        const quote = mark.nextElementSibling;
        const icon = mark.querySelector('svg').getBoundingClientRect();
        const words = document.createRange();
        words.selectNodeContents(quote.querySelector('.md-p'));
        // Chromium can report a separate rectangle for the space at a soft wrap.
        const lines = [...words.getClientRects()].filter((r, i, rects) => !i || r.top > rects[i - 1].top)
          .map(r => ({ left: r.left, middle: r.top + r.height / 2 }));
        const style = getComputedStyle(quote);
        return { lines, right: icon.right, middle: icon.top + icon.height / 2, size: icon.width,
          font: parseFloat(style.fontSize), italic: style.fontStyle, color: style.color, ink: getComputedStyle(mark).color };
      });
      layouts.push({ width, ...layout });
      console.log(engine, width, JSON.stringify(layout));
      await mark(false);
      await section(multi).locator('.stack-replies .message-card[data-folded=true]').waitFor();
      await snap('read');
      await select(plain);
      await card(plain).waitFor();
      assert.equal(await cover(plain).count(), 0);
      if (await toggle(plain).getAttribute('aria-expanded') === 'false') await press(toggle(plain));
      const run = section(plain).locator('.stack-run[aria-expanded=false]:visible');
      if (await run.count()) await press(run);
      await snap('uncovered');
      for (const [id, attribute] of [[adjacent, 'data-reply-parent-visible'], [repeated, 'data-reply-echo']]) {
        const bubble = card(plain, id);
        await bubble.waitFor();
        assert.ok(await bubble.evaluate((node, name) => node.hasAttribute(name), attribute), attribute);
        const hidden = bubble.locator('.message-preview > .reply-basis-mark');
        assert.equal(await hidden.count(), 1);
        assert.equal(await hidden.evaluate(mark => getComputedStyle(mark).display), 'none', attribute);
      }
      await select(single);
      await card(single).waitFor();
      assert.equal(await toggle(single).getAttribute('aria-expanded'), 'true', 'manual expansion survives a return');
      await press(toggle(single));
      await card(single).waitFor({ state: 'hidden' });
      const choice = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'message.choose');
      await press(cover(single).getByRole('button', { name: 'Sunday', exact: true }));
      assert.equal((await (await choice).json()).status, 'committed');
      await card(single).waitFor();
      assert.equal(await section(single).getAttribute('data-fold'), 'open');
      await snap('answered');
      assert.deepEqual(failures, []);
      console.log(engine, width, 'passed');
    } catch (error) {
      console.error(failures, await page.locator('#messages > [data-center-dossier]').evaluateAll(nodes =>
        nodes.map(node => [node.dataset, node.innerText, [...node.querySelectorAll('[data-id]')].map(c => [c.dataset.id, c.hidden, c.dataset.folded])])));
      await snap('failure');
      throw error;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}

// Check both widths after collecting the paired screenshots, including on the control.
for (const { width, lines, right, middle, size, font, italic, color, ink } of layouts) {
  assert.equal(italic, 'italic');
  assert.equal(ink, color);
  assert.ok(Math.abs(middle - lines[0].middle) < 3, 'arrow shares the first line of the reason');
  assert.ok(lines[0].left > right && lines[0].left - right < font / 2, 'arrow immediately precedes the reason');
  assert.ok(Math.abs(size - font) < 1, 'arrow follows the reason font size');
  if (width === 390) assert.ok(lines.length > 1, 'phone exercises wrapping');
  assert.ok(lines.every(line => Math.abs(line.left - lines[0].left) < 1), 'wrapped lines align under the text');
}

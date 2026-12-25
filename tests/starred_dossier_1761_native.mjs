// Exercise the real window and card controls. The same probe runs against
// the control checkout by starting the fixture and loading its build in cwd.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', look = 'black'] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['stack-order.mjs', 'reply-stacks.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser;
try {
  const { origin, actor, token, instance_id } = await control({ method: 'ready' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch }, steady_dossier_order } =
    await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const setting = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: '1761-enable', kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: steady_dossier_order.revision, authority: { authority_id, authority_epoch } },
  }) })).json();
  assert.equal(setting.status, 'committed', JSON.stringify(setting));
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME_FOR_TESTING } : {});
  for (const width of [1280, 390]) {
    const mobile = width === 390, topic = 'origami-' + width;
    const paged = mobile === (look === 'black'), last = paged ? 106 : 10;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Paper cranes' }] });
    const ids = [];
    let serial = 0;
    async function commit(request) {
      const receipt = await control({ ...request, operation_id: topic + '-' + ++serial, sender: actor });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    }
    for (let n = 0; n <= last; n++) {
      ids.push(await commit({ method: 'agent_message', topic_id: topic, whole_topic: true,
        body: n ? 'Crane ' + n + ' is ready.' : 'Fold cranes for the workshop.',
        ...(n && { post_args: { reply_to: ids[0], reply_without_quote: 'This updates the entire project.' } }) }));
    }
    const root = ids[0], stars = [3, last - 2];
    await commit({ method: 'stack_act', kind: 'message.fold', message_id: ids[3], args: { folded: true } });
    for (const n of stars) await commit({ method: 'stack_act', kind: 'message.star', message_id: ids[n], args: { starred: true } });
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: 'reduce',
      colorScheme: 'dark', hasTouch: mobile, isMobile: mobile });
    await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    page.setDefaultTimeout(8000);
    const result = { width, paged, look, engine, version: browser.version(), reads: [], states: [], errors: [] };
    report.push(result);
    page.on('pageerror', error => result.errors.push(error.message));
    function args(request) {
      if (!request.url().endsWith('/api/view')) return;
      const requestBody = request.postDataJSON();
      if (requestBody.name === 'topic_messages' && requestBody.args.topic_id === topic) return requestBody.args;
    }
    page.on('request', request => {
      const read = args(request);
      if (read?.message_ids) result.reads.push(read.message_ids.map(id => ids.indexOf(id)));
      if (read?.dossier_id && read.cursor) result.reads.push('earlier');
    });
    const section = page.locator('#messages > [data-center-dossier][data-stack="' + root + '"]');
    const toggle = section.locator(':scope > .stack-toggle');
    const card = n => section.locator('.message-card[data-id="' + ids[n] + '"]');
    const mark = n => card(n).locator('.message-author .card-star');
    const press = locator => mobile ? locator.tap() : locator.click();
    const rows = () => section.locator('.stack-replies > [data-id]:visible')
      .evaluateAll((nodes, ids) => nodes.map(node => ids.indexOf(node.dataset.id)), ids);
    async function check(name, open, expected = stars) {
      await section.locator('.stack-toggle[data-state="' + (open ? 'open' : 'folded') + '"]').waitFor();
      for (const n of expected) {
        await card(n).locator(':scope > .message-preview:visible').waitFor();
        assert.equal(await mark(n).getAttribute('aria-pressed'), 'true');
        assert.equal(await card(n).count(), 1);
        assert.match(await card(n).innerText(), new RegExp('Crane ' + n + ' is ready'));
      }
      const shown = await rows();
      assert.deepEqual(shown.filter(n => expected.includes(n)), expected);
      if (!open) assert.deepEqual(shown, expected);
      const lines = await section.locator('.stack-run-count:visible').allTextContents();
      result.states.push({ name, shown, lines });
      console.log(width, name, shown, lines);
      await toggle.evaluate(node => node.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: join(out, width + '-' + name + '.png') });
    }
    try {
      const first = page.waitForResponse(response => args(response.request())?.dossier_id === root);
      await page.goto(origin + '/?topic=' + topic + '&message=' + root + '&land=dossier');
      const initial = await (await first).json();
      result.initial = initial.items.map(item => ids.indexOf(item.id));
      result.projected = (initial.positions?.[root] ?? initial.items[0].stack_position).starred.map(id => ids.indexOf(id));
      assert.equal(result.initial.includes(3), !paged);
      assert.ok(result.projected.includes(3));
      await page.locator('body[data-ready=true]').waitFor();
      result.build = await verifyPencilBuild(page, build);
      await toggle.waitFor();
      await press(toggle);
      await check('immediate-close', false);
      await press(toggle);
      await check('open', true);
      assert.equal((await rows()).includes(4), false, 'the neighbour is still folded');
      assert.ok(!result.reads.includes('earlier'), 'no automatic history expansion');
      if (paged) {
        const reads = result.reads.filter(read => read.includes(3));
        assert.equal(reads.length, 1);
        assert.ok(reads[0].every(n => stars.includes(n)), 'only stars are fetched by name');
      } else {
        assert.deepEqual(result.states.at(-1).lines, ['··· 2 replies', '··· 4 replies', '··· 1 reply']);
      }
      await press(section.locator('.stack-run[aria-expanded=false]:visible').first());
      await section.locator('.stack-run[aria-expanded=true]:visible').first().waitFor();
      await press(toggle);
      await check('reclosed', false);
      if (paged) assert.ok(result.reads.includes('earlier'), 'the explicit button still loads the earlier page');
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      await check('reload', true);
      await press(section.locator('.stack-star:visible'));
      await section.locator('.message-card.waiting-landing[data-id="' + ids[3] + '"]').waitFor();
      assert.ok(await card(3).evaluate(node => node.getBoundingClientRect().top < innerHeight && node.getBoundingClientRect().bottom > 0));
      assert.equal(await card(3).evaluate(node => node.closest('[data-dossier]').dataset.dossier), root);
      const change = async (n, starred) => {
        if (starred) await card(n).focus();
        const [reply] = await Promise.all([
          page.waitForResponse(response => response.url().endsWith('/api/command') &&
            response.request().postDataJSON()?.kind === 'message.star'),
          press(mark(n)),
        ]);
        assert.equal(reply.request().postDataJSON().target.message_id, ids[n]);
        assert.equal((await reply.json()).status, 'committed');
        await card(n).locator('.card-star[aria-pressed="' + starred + '"]').waitFor({ state: 'attached' });
      };
      await change(3, false);
      await change(last, true);
      await press(toggle);
      await check('changed-stars', false, [last - 2, last]);
      assert.deepEqual(result.errors, []);
    } catch (error) {
      await page.screenshot({ path: join(out, width + '-error.png') });
      console.error(result.errors, result.reads, await rows(), (await section.innerText({ timeout: 500 }).catch(() => 'no dossier')).slice(0, 700), errors());
      throw error;
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  if ((await exit).code !== 0) process.stderr.write(errors());
}

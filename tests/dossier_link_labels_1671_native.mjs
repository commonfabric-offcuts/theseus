import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['message-preview.mjs', 'message-format.mjs', 'reply-stacks.mjs', 'open-dossiers.mjs', 'fold.mjs']);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin), {
    ...init, headers: { ...init.headers, Origin: origin },
  }));
  const { authority: { authority_id, authority_epoch }, steady_dossier_order: order } = await api.bootstrap();
  if (order.enabled) {
    const receipt = await api.command({
      v: 1, instance_id, operation_id: '1671-all-dossiers', kind: 'dossier_order.set', target: {},
      args: { enabled: false }, expected: { order_revision: order.revision, authority: { authority_id, authority_epoch } },
    });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  const commit = async (operation_id, request) => {
    const receipt = await control({ operation_id, ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const topic = 'route-map-1671';
  const other = 'fixture-outside-agent';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Planning walking routes', participants: [agent, other] }] });
  const body = 'See [the _map_](https://example.test/harbor/west).';
  const { message_id: root } = await commit('1671-opening', {
    method: 'agent_message', topic_id: topic, sender: agent, join: true, member: true, read: true,
    whole_topic: true, body, post_args: { intent: 'tell', addressees: [actor], divergence_reason: 'A separate map.' },
  });
  const { message_id: reply } = await commit('1671-reply', {
    method: 'agent_message', topic_id: topic, sender: actor, reply_to: root, read: true, body,
    intent: 'tell', addressees: [agent],
  });
  await commit('1671-open', { method: 'stack_act', sender: actor, kind: 'stack.level',
    message_id: root, args: { level: 'open' } });
  await commit('1671-fold', { method: 'stack_act', sender: actor, kind: 'message.fold',
    message_id: reply, args: { folded: true } });

  const target = 'https://example.test/harbor/west', addressLabel = 'https://example.test/old-map';
  const quiet = (id, label) => commit(id, {
    method: 'agent_message', topic_id: topic, sender: agent, whole_topic: true, read: true,
    body: `See [${label}](${target}) here.`,
    post_args: { intent: 'tell', addressees: [other], divergence_reason: 'A note for the other walker.' },
  });
  const plain = await quiet('1671-quiet-map', 'the _map_');
  const address = await quiet('1671-quiet-address', addressLabel);

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1440]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    const faults = [];
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => faults.push(error.message));
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const press = button => phone ? button.tap() : button.click();
    const shot = state => page.screenshot({ path: join(out, `${width}-${look}-${state}.png`) });
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const dismiss = page.getByRole('button', { name: 'Close For you', exact: true });
      if (await dismiss.isVisible()) await press(dismiss);
      const served = await verifyPencilBuild(page, build);
      const stack = page.locator(`#messages > .reply-stack[data-dossier="${root}"]`);
      const title = stack.locator('.stack-name:visible').first();
      const fold = stack.locator(`[data-id="${reply}"] .message-folded .folded-words`);
      const record = stack.locator(':scope > .stack-record-toggle');
      if (!await fold.isVisible() && await record.isVisible()) await press(record);
      await title.waitFor();
      await fold.waitFor();
      await fold.scrollIntoViewIfNeeded();
      await shot('feed');
      const tab = await title.textContent(), folded = await fold.textContent();

      const coordination = page.getByRole('button', { name: /^Show agent coordination/ });
      if (await coordination.getAttribute('aria-pressed') === 'false') await press(coordination);
      const automaticLinks = [];
      for (const { message_id } of [plain, address]) {
        const words = page.locator(`.message-fold[data-id="${message_id}"] .fold-line .fold-words`);
        await words.waitFor();
        automaticLinks.push(await words.locator('a').evaluateAll(links => links.map(link => [link.textContent, link.href])));
        await words.scrollIntoViewIfNeeded();
      }
      await shot('automatic');
      const dock = page.locator(phone ? '#open-dossiers-popup' : '#things [data-key="dossiers"]');
      if (await dock.getAttribute('open') === null)
        await press(phone ? page.locator('#open-dossiers-count') : dock.locator('summary'));
      const railTitle = dock.locator(`[data-open-dossier="${root}"] .open-dossier-title`);
      await railTitle.waitFor();
      await shot('rail');
      const rail = await railTitle.textContent();
      results.push({ width, look, tab, folded, rail, automaticLinks, faults, served });
    } finally {
      await page.close();
    }
  }
  assert.equal(results.length, 4);
  for (const { width, look, tab, folded, rail, automaticLinks, faults } of results) {
    assert.deepEqual(faults, []);
    assert.deepEqual({ tab, folded, rail }, { tab: 'See the map.', folded: 'See the map.', rail: 'See the map.' },
      `${width}px ${look} preview labels`);
    assert.deepEqual(automaticLinks, [[['the map', target]], [[addressLabel, target]]],
      `${width}px ${look} automatic fold links`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify(results, null, 2) + '\n');
  assert.equal((await exit).code, 0, errors());
}

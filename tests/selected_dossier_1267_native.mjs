import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', widthArgument] = process.argv.slice(2);
const widths = widthArgument ? [Number(widthArgument)] : [1440, 390];
await mkdir(output, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;

try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  const otherAgent = 'fixture-outside-agent', topic = 'selected-dossier-1267', destination = 'moved-dossier-1267';
  let serial = 0;
  const view = (name, args) => control({ method: 'agent_view', name, args, actor });
  async function commit(request) {
    const receipt = await control({ ...request, operation_id: `selected-dossier-${++serial}` });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  }
  const post = (body, options = {}) => commit({
    method: 'agent_message', topic_id: topic, sender: 'person', source: 'topic', body,
    divergence_reason: 'A separate fixture dossier.', ...options,
  });
  const act = (kind, message_id, args) => commit({ method: 'stack_act', sender: actor, kind, message_id, args });
  const [opening] = await control({ method: 'navigation_topics',
    topics: [{ id: topic, title: 'Survey reports', participants: [agent, otherAgent] },
      { id: destination, title: 'Moved survey reports', participants: [agent, otherAgent] }] });
  const opener = opening.result.message_id;
  const { message_id: paged } = await post('Earlier field report');
  for (let index = 0; index < 12; index++) await post(`Daily report ${index + 1}`);
  const { message_id: active } = await post('Active route report');
  const { message_id: kept, seq: keptSeq } = await post('Archived route report');
  await act('message.star', kept, { starred: true });
  await act('stack.aside', kept, { through: keptSeq });
  const { message_id: coordination } = await post('Coordination with survey team', { sender: agent, addressees: [otherAgent] });
  await post('Initial coordination reply', { sender: otherAgent, addressees: [agent],
    reply_to: coordination, reply_without_quote: 'A fixture reply to the survey team.' });
  const pageAnswer = await view('topic_dossiers', { topic_id: topic });
  assert.equal(pageAnswer.items.some(item => item.id === paged), false, 'The earlier dossier is outside the initial page.');
  const { steady_dossier_order: preference } = await view('capabilities', {});
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const bootstrap = await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const { authority_id, authority_epoch } = bootstrap.authority;
  const setter = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: 'selected-dossier-enable', kind: 'dossier_order.set',
    target: {}, expected: { order_revision: preference.revision, authority: { authority_id, authority_epoch } },
    args: { enabled: true },
  }) })).json();
  assert.equal(setter.status, 'committed', JSON.stringify(setter));
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const width of widths) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 890 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(8500);
    const result = { width, checked: [], errors: [] };
    results.push(result);
    page.on('pageerror', error => result.errors.push(error.message));
    const press = button => phone ? button.tap() : button.click();
    const center = page.locator('#messages > .reply-stack[data-center-dossier]:visible');
    const reply = page.locator('#inline-center-dossier-reply textarea:visible');

    async function check(root, message, scenario, foldedWords = null) {
      const section = center.and(page.locator(`[data-dossier="${root}"]`));
      const entry = foldedWords ? section.getByText(foldedWords, { exact: false }).first()
        : section.locator(`.message-card[data-id="${message}"]:visible`);
      await entry.waitFor();
      await reply.and(page.locator(`[id="reply-${root}-writing-body"]`)).waitFor();
      assert.equal(await center.count(), 1);
      const beforeReply = await entry.evaluate(card => {
        const composer = document.querySelector('#inline-center-dossier-reply');
        return Boolean(card.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING);
      });
      assert.ok(beforeReply, `${scenario}: the message comes before the Reply box.`);
      result.checked.push(scenario);
    }

    async function select(root) {
      const dock = page.locator(phone ? '#open-dossiers-popup' : '#things .things-sec[data-key=dossiers]');
      if (phone) await press(page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first());
      else if (!await dock.locator('button[data-open-dossier]:visible').count())
        await press(dock.locator('.things-disclosure'));
      await dock.locator('button[data-open-dossier]:visible').first().waitFor();
      const row = dock.locator(`button[data-open-dossier="${root}"]:visible`);
      for (let count = 0; count < 4 && !await row.isVisible(); count++) {
        const more = dock.locator('.open-dossiers-more:visible');
        if (!await more.count()) break;
        await press(more.first());
      }
      await press(row);
    }

    try {
      await page.goto(`${origin}/?topic=${topic}&message=${active}&land=dossier`);
      await page.locator('body[data-ready=true]').waitFor();
      await check(active, active, 'startup');
      await select(kept);
      await check(kept, kept, 'archived-starred');
      await select(opener);
      await check(opener, opener, 'active');
      await select(paged);
      await check(paged, paged, 'paged');
      await select(coordination);
      await check(coordination, coordination, 'agent-only');
      assert.equal(await page.locator('#messages').getAttribute('data-show-coordination'), 'false');
      const liveWords = `Coordination update for the survey team from the ${phone ? 'phone' : 'desktop'} check`;
      const { message_id: arrival } = await post(liveWords, {
        sender: agent, reply_to: coordination, reply_without_quote: 'Another fixture observation.', addressees: [otherAgent],
      });
      await check(coordination, arrival, 'live refresh', liveWords);
      await page.screenshot({ path: join(output, `${width}-coordination.png`) });
      await select(active);
      await check(active, active, 'return to active');
      await press(page.getByRole('tab', { name: 'Agents', exact: true }));
      await page.locator('#messages').waitFor({ state: 'hidden' });
      await press(page.getByRole('tab', { name: 'Feed', exact: true }));
      await check(active, active, 'return from Agents');
      const { message_id: moving } = await post('Survey report to move');
      await select(moving);
      await check(moving, moving, 'before a live move');
      await act('stack.move', moving, { topic_id: destination });
      await center.waitFor({ state: 'hidden' });
      await reply.waitFor({ state: 'hidden' });
      await page.locator('#inline-kind-dossier-reply').waitFor({ state: 'detached' });
      await page.locator('.one-dossier-caught-up').waitFor();
      result.checked.push('selection and Reply clear after a live move');
      assert.deepEqual(result.errors, []);
    } catch (error) {
      result.failure = String(error);
      await page.screenshot({ path: join(output, `${width}-failure.png`) }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(output, 'results.json'), JSON.stringify({ engine, results }, null, 2) + '\n');
}

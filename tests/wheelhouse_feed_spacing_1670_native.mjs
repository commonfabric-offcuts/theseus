import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', mode = 'serving'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['stack-look.css', 'wheelhouse.css']);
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
  const command = async (kind, target, args, expected = {}) => {
    const receipt = await api.command({
      v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
      expected: { authority: { authority_id, authority_epoch }, ...expected },
    });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  if (!order.enabled)
    await command('dossier_order.set', {}, { enabled: true }, { order_revision: order.revision });
  const workspace = 'river-survey';
  const { conversation_id: conversation } = await command('workspace.create', {}, {
    id: workspace, title: 'River survey', team: [agent], coordinator: agent,
  });
  const topic = 'river-crossing';
  const opening = 'river-crossing-opening';
  await command('opening.save', { opening_id: opening }, {
    workspace_id: workspace, topic_id: topic, title: 'Survey the crossing',
    participants: [agent], body: 'The river crossing needs a survey.', attachments: [],
  }, { opening_revision: 0 });
  const { message_id: topicRoot } = await command('opening.publish', { opening_id: opening }, {}, { opening_revision: 1 });
  const post = async (topic_id, body, post_args = {}) => {
    const receipt = await control({
      method: 'agent_message', operation_id: crypto.randomUUID(), topic_id,
      sender: agent, whole_topic: true, body, post_args,
    });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const outcomeRoot = await post(conversation, 'Late survey report', { intent: 'tell', addressees: [actor] });
  const reply = (topicId, parent) => post(topicId, 'The crew can start on Thursday.', {
    reply_to: parent, reply_without_quote: 'The fixture replies to the whole report.',
  });
  await reply(topic, topicRoot);
  await reply(conversation, outcomeRoot);
  if (mode === 'quiet') {
    await post(topic, 'Which survey starts first?', {
      intent: 'ask', addressees: [actor], divergence_reason: 'Separate survey choice.',
      ask_wait: { root_id: null, cover_revision: 0, questions: [{
        actor_id: actor, text: 'Which survey starts first?', options: ['Bridge', 'Ford'], default: 'Bridge', reason: null,
      }] },
    });
  }

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1440]) for (const [scope, id, root] of [
    ['topic', topic, topicRoot],
    ['outcome', conversation, outcomeRoot],
  ]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 890 }, colorScheme: 'dark',
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    try {
      await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
      await page.goto(origin + `/?topic=${id}&message=${root}&land=dossier`);
      await page.locator('body[data-ready=true]').waitFor();
      await verifyPencilBuild(page, build);
      const stack = page.locator(`#messages[data-single-dossier-view] > [data-center-dossier][data-dossier="${root}"]`);
      const title = stack.locator(':scope > .stack-frame-head > .stack-head');
      await title.waitFor();
      const summary = page.locator('#outcome-summary');
      const withSummary = scope === 'outcome' && mode === 'quiet';
      if (withSummary) await summary.getByRole('button', { name: '1 waits on you' }).waitFor();
      else assert.equal(await summary.isVisible(), false);
      await page.evaluate(async () => {
        await document.fonts.ready;
        scrollTo(0, 0);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      assert.equal(await page.locator('#feed-wheelhouse').isVisible(), false);
      const geometry = await title.evaluate(node => {
        const stack = node.closest('.reply-stack');
        const number = css => parseFloat(css);
        const edge = document.querySelector('#outcome-summary:not([hidden])') ??
          document.querySelector('.topic-header-bar');
        const styles = getComputedStyle(stack);
        const stackTop = stack.getBoundingClientRect().top;
        const tabTop = node.getBoundingClientRect().top;
        return {
          look: document.documentElement.dataset.look,
          tabHeight: stackTop - tabTop,
          margin: number(styles.marginBlockStart),
          gap: tabTop - edge.getBoundingClientRect().bottom,
          stackGap: styles.getPropertyValue('--stack-gap').trim(),
        };
      });
      const result = { width, scope, withSummary, geometry, faults };
      results.push(result);
      await page.screenshot({ path: join(out, `${width}-${scope}.png`) });
      console.log(JSON.stringify(result));
    } finally {
      await page.close();
    }
  }
  assert.equal(results.length, 4);
  for (const result of results) {
    const { geometry, faults } = result;
    assert.deepEqual(faults, []);
    assert.equal(geometry.look, 'black');
    assert.ok(geometry.tabHeight > 30);
    assert.ok(geometry.gap >= 0, JSON.stringify(result));
    assert.ok(Math.abs(geometry.margin - geometry.tabHeight) < 2, `A hidden Wheelhouse left extra space: ${JSON.stringify(result)}`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify(results, null, 2) + '\n');
  assert.equal((await exit).code, 0, errors());
}

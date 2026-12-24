import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const width = Number(process.env.AIM_PREVIEW_WIDTH || 390);
const baseline = process.env.AIM_PREVIEW_BASELINE === '1';
const picture = process.env.AIM_PREVIEW_SHOT;
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'actor_name', actor_id: agent, name: 'Builder' });
  const send = (operation_id, intent, body, extra) => control({
    method: 'agent_message', whole_topic: true, refusable: true, operation_id, body,
    post_args: { intent, addressees: [actor], divergence_reason: 'Separate test subject.', ...extra },
  });
  const tell = () => send('ask-policy-tell', 'tell', 'Can you send the receipt?');
  const ask = await send('ask-policy-ask', 'ask', 'When is the inspection?', {
    go_ahead: false,
    ask_wait: { root_id: null, cover_revision: 0, questions: [
      { actor_id: actor, text: 'When is the inspection?', options: [], default: null, reason: 'Only you know the timing.' },
    ] },
  });
  const first = await tell();
  assert.deepEqual(await tell(), first);
  if (baseline) {
    assert.equal(first.status, 'committed', JSON.stringify(first));
    assert.equal(ask.status, 'committed', JSON.stringify(ask));
  } else {
    for (const [receipt, code] of [[first, 'QUESTION_IN_TELL'], [ask, 'CHOICES_NEEDED']]) {
      assert.equal(receipt.error?.code, code, JSON.stringify(receipt));
      assert.equal(receipt.recorded, true);
    }
  }
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width, height: 840 }, hasTouch: width < 500 });
  await page.goto(origin + '/?health');
  await page.locator('body[data-ready=true]').waitFor();
  const detail = page.locator(`details[data-key="agent:${agent}"]`);
  if (!await detail.evaluate(node => node.open)) await detail.locator('summary').click();
  const lines = await detail.locator('p').allTextContents();
  const count = lines.find(line => line.startsWith('Sends refused:'));
  assert.equal(count, baseline ? undefined : 'Sends refused: 1 question in a Tell, 1 Ask without choices or Go ahead.');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  await detail.scrollIntoViewIfNeeded();
  if (picture) await page.screenshot({ path: picture });
  console.log(JSON.stringify({ baseline, width, count: count || null }));
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}

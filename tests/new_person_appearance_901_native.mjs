import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const topic = '901-new-person';
const afterSetup = {
  'theseus-look': 'paper', 'theseus-type': 'editorial', 'theseus-agent-colors': 'vivid',
  'theseus-rail-spacing': 'regular',
};
const ready = page => page.locator('body[data-ready=true]').waitFor();
const pressed = (page, name) => page.getByRole('button', { name, exact: true }).getAttribute('aria-pressed');

try {
  const { origin, instance_id: instanceId, actor, agent, token } = await control({ method: 'ready' });
  const marker = 'theseus-new-person:' + actor;
  afterSetup[marker] = '1';
  const readDim = async page => {
    const response = await page.request.post(origin + '/api/view', {
      headers: { Authorization: `Bearer ${token}`, Origin: origin },
      data: { name: 'rail_dimming', args: {} },
    });
    assert.equal(response.status(), 200);
    const result = await response.json();
    assert.ok(!result.error, JSON.stringify(result.error));
    return { selected: result.value.selected, revision: result.dim_revision };
  };
  const savedDim = page => page.locator('.rail-dim[aria-description="Dim views are kept in Core on your devices"]').waitFor();
  const paragraphKey = JSON.stringify(['aim-next', instanceId, actor, 'text-display', 'break-out-paragraphs']);
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field notes' }] });
  const posting = await control({
    method: 'agent_message', operation_id: '901-field-note', sender: agent, topic_id: topic,
    join: true, read: true, source: 'topic', divergence_reason: 'Isolated appearance fixture.',
    body: 'The early group will meet beside the stone gate before heading up the shaded trail. The second group will check the printed map and take the path past the old oak.',
  });
  assert.equal(posting.status, 'committed');
  const words = '.message-card[data-id="' + posting.result.message_id + '"] > .message-preview';

  async function open(seed, inspect) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, colorScheme: 'light' });
    try {
      await context.addInitScript(values => {
        if (sessionStorage.getItem('fixture-901-seeded')) return;
        for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
        sessionStorage.setItem('fixture-901-seeded', '1');
      }, seed);
      const page = await context.newPage(), faults = [];
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => faults.push(error.message));
      await page.goto(origin + '/?topic=' + topic);
      await ready(page);
      await inspect(page);
      assert.deepEqual(faults, []);
    } finally {
      await context.close();
    }
  }

  await open({}, async page => {
    for (const choice of ['Bookends', 'System', 'Quiet', 'Regular', 'Joined']) {
      assert.equal(await pressed(page, choice), 'true', choice);
    }
    assert.equal(await page.locator(words + ' > .md-p').count(), 1);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), paragraphKey), null);
    await savedDim(page);
    assert.equal(await pressed(page, 'Show all rows'), 'true');
    assert.deepEqual(await readDim(page), { selected: 0, revision: 0 });
    await page.screenshot({ path: join(output, 'ordinary-defaults.png') });
  });

  await open(afterSetup, async page => {
    assert.deepEqual(await page.evaluate(() => {
      const { look, type, agentColors } = document.documentElement.dataset;
      return { look, type, agentColors };
    }), { look: 'paper', type: 'editorial', agentColors: 'vivid' });
    for (const choice of ['Paper', 'Editorial', 'Vivid', 'Regular', 'Broken out',
      'Agent pills', 'Agent cards', 'Yellow', 'Light on', 'Middle', 'Slate']) {
      assert.equal(await pressed(page, choice), 'true', choice);
    }
    await savedDim(page);
    assert.equal(await pressed(page, 'Dim view 1'), 'true');
    assert.deepEqual(await readDim(page), { selected: 1, revision: 1 });
    await page.screenshot({ path: join(output, 'setup-defaults.png') });
    assert.equal(await page.locator(words + ' > [data-sentence-paragraph]').count(), 2);
    assert.deepEqual(await page.evaluate(([marker, key]) => ({
      marker: localStorage.getItem(marker), paragraphs: localStorage.getItem(key),
    }), [marker, paragraphKey]), { marker: null, paragraphs: 'on' });
    await page.getByRole('button', { name: 'Joined', exact: true }).click();
    await page.reload();
    await ready(page);
    assert.equal(await pressed(page, 'Joined'), 'true');
    assert.equal(await page.evaluate(key => localStorage.getItem(key), paragraphKey), 'off');
    await savedDim(page);
    assert.deepEqual(await readDim(page), { selected: 1, revision: 1 });
    await page.getByRole('button', { name: 'Dim view 2', exact: true }).click();
    await savedDim(page);
    assert.deepEqual(await readDim(page), { selected: 2, revision: 2 });
  });



  await open({ ...afterSetup, 'theseus-look': 'black', 'theseus-rail-spacing': 'roomy', [paragraphKey]: 'off' }, async page => {
    await savedDim(page);
    assert.equal(await pressed(page, 'Dim view 2'), 'true');
    assert.deepEqual(await readDim(page), { selected: 2, revision: 2 });
    await page.screenshot({ path: join(output, 'saved-dim.png') });
    for (const choice of ['Black', 'Roomy', 'Joined']) assert.equal(await pressed(page, choice), 'true', choice);
    assert.deepEqual(await page.evaluate(([marker, key]) => ({
      marker: localStorage.getItem(marker), paragraphs: localStorage.getItem(key),
    }), [marker, paragraphKey]), { marker: null, paragraphs: 'off' });
  });
  console.log('PASS setup appearance and first-run Dim, existing Core Dim, and ordinary defaults');
} finally {
  try { await browser.close(); }
  finally {
    child.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}

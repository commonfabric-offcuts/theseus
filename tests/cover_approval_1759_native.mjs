// Run from candidate and control (--before). Only the disposable HTTP fixture
// receives schedule commands. No sender, service or real recipient is involved.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before');
const build = pencilBuild(['cover-actions.mjs', 'cover-history.mjs', 'cover-schedule.mjs', 'stack-look.css',
  ...before ? [] : ['cover-approval.mjs']]);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
const workspace_id = 'harbor', results = [], faults = [];
let browser;

async function setup(actor, agent, topic_id) {
  const seed = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result;
  };
  await control({ method:'navigation_topics', topics:[{ id:topic_id, workspace_id, title:'Harbor forecast', participants:[agent] }] });
  const post = (sender, body, args) => seed({ method:'agent_message', topic_id, source:'topic', sender, body, ...args });
  const { message_id } = await post(actor, 'Sailing forecast', { divergence_reason:'An isolated forecast fixture.' });
  const reply = await post(agent, 'I can send the morning forecast.', {
    reply_to:message_id, reply_without_quote:'The whole forecast matters.', join:true });
  const act = (kind, args) => seed({ method:'stack_act', kind, message_id, sender:agent, args });
  await act('stack.birth', { nature:'Tracking', reply_id:reply.message_id, stands:'Clear skies after 10 AM.',
    done_when:'The crew gets the morning forecast.' });
  const cover = risky => act('stack.cover', { actions:[{ id:'send', owner:agent, text:'Send the forecast', risky }] });
  await cover('This sends an iMessage to the crew.');
  const view = async () => (await control({ method:'agent_view', actor, name:'dossier_cover', args:{message_id} })).cover.actions[0];
  return { message_id, view, cover };
}

async function run(context, key, topic, phone, origin, { message_id, view, cover }) {
  const page = await context.newPage(), commands = [];
  const record = { key, shots:[] };
  results.push(record);
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => faults.push([key, error.message, error.stack]));
  page.on('request', request => {
    if (request.url().endsWith('/api/command') && request.postDataJSON()?.kind.startsWith('action.'))
      commands.push(request.postDataJSON());
  });
  const sheet = page.locator('#messages .reply-stack[data-stack="' + message_id + '"] > .dossier-cover');
  const clock = sheet.locator('[data-schedule-action=send]');
  const dialog = page.locator('dialog.cover-schedule-picker[open]');
  const ask = dialog.getByRole('checkbox', { name:'Ask me before it runs' });
  const button = name => dialog.getByRole('button', { name, exact:true });
  const save = dialog.locator('.cover-schedule-save'), add = dialog.getByRole('combobox', { name:'Add approved destination' });
  const approval = sheet.locator('.cover-approval');
  const revoke = approval.getByRole('button', { name:/Revoke approval/ });
  const press = node => phone ? node.tap() : node.click();
  const shot = async (name, node) => {
    await page.mouse.move(1, 1);
    await node.evaluate(async el => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
    const bounds = await node.evaluate(el => {
      const {left, right, top, bottom} = el.getBoundingClientRect();
      return { left, right, top, bottom, width:innerWidth, height:innerHeight, overflow:el.scrollWidth - el.clientWidth };
    });
    assert.ok(bounds.left >= -1 && bounds.right <= bounds.width + 1 && bounds.overflow <= 1, JSON.stringify(bounds));
    if (node === dialog) assert.ok(bounds.top >= -1 && bounds.bottom <= bounds.height + 1, JSON.stringify(bounds));
    await node.screenshot({ path:join(out, key + '-' + name + '.png'), animations:'disabled' });
    record.shots.push({ name, bounds });
  };
  async function grant(capture) {
    await press(clock);
    assert.ok(await ask.isChecked());
    await press(ask);
    if (before) {
      assert.equal(await add.count(), 0);
      assert.ok(await save.isEnabled());
      await shot('before', dialog);
      return;
    }
    assert.ok(await save.isEnabled());
    assert.match(await dialog.innerText(), /Each send still needs approval/);
    assert.deepEqual(await add.locator('option').allTextContents(), ['+ Add', 'Sailing crew · iMessage', 'Marina · iMessage']);
    await add.selectOption({label:'Marina · iMessage'});
    await press(dialog.getByRole('button', {name:'Remove Marina · iMessage'}));
    assert.ok(await save.isEnabled());
    await add.selectOption({label:'Sailing crew · iMessage'});
    assert.equal(await dialog.locator('.cover-schedule-note').innerText(),
      'Runs without asking · This sends an iMessage to the crew.');
    if (capture) await shot('chosen', dialog);
    await press(save);
    await dialog.waitFor({state:'detached'});
    await revoke.waitFor();
    assert.match(await approval.innerText(), /Runs without asking · approved by/);
    assert.deepEqual((await view()).schedule.standing.scope, [{ channel:'imessage', to:'a'.repeat(64) }]);
    if (capture) await shot('cover', sheet);
  }
  try {
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await clock.waitFor();
    await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), key.split('-')[2]);
    for (const method of ['cover', 'picker', 'check']) {
      await grant(method === 'cover');
      if (before) return;
      if (method === 'cover') await press(revoke);
      else {
        await press(clock);
        await button('Ask again').waitFor();
        assert.match(await dialog.innerText(), /sends to Sailing crew · you approved/);
        if (method === 'picker') await shot('approved', dialog);
        await press(method === 'check' ? ask : button('Ask again'));
        await dialog.waitFor({state:'detached'});
      }
      await approval.waitFor({state:'detached'});
      assert.deepEqual(commands.at(-1).args.schedule, {confirm_first:true});
      const {schedule} = await view();
      assert.equal(schedule.confirm_first, true);
      assert.equal(schedule.standing, undefined);
    }
    await grant(false);
    await cover('The forecast now includes dock notices.');
    await approval.waitFor({state:'detached'});
    await press(clock);
    assert.ok(await ask.isChecked());
    assert.match(await dialog.innerText(), /Asking again: the action changed/);
    await shot('cleared', dialog);
    await press(button('Cancel'));
    await press(sheet.locator('.cover-history-toggle'));
    await sheet.getByText('Approval cleared · the action changed').waitFor();
    await shot('history', sheet);
    assert.equal(commands.length, 7);
    assert.equal(new Set(commands.map(c => c.operation_id)).size, commands.length);
    record.operations = commands.length;
    console.log(key, 'passed');
  } catch (error) {
    console.error(key, await sheet.allInnerTexts(), await dialog.allInnerTexts(), faults);
    await page.screenshot({ path:join(out, key + '-failure.png') });
    throw error;
  }
}

try {
  const { origin, actor, agent } = await control({method:'ready'});
  await control({method:'navigation_workspaces', workspaces:[{id:workspace_id, title:'Weather', team:[agent]}]});
  if (!before) await control({method:'approved_routes_1759'});
  browser = await driver.launch(engine === 'chromium' ? {executablePath:process.env.AIM_CHROME} : {});
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
    if (flags.includes('--quick') && (width !== 390 || look !== 'black')) continue;
    const key = [engine, width, look].join('-'), phone = width === 390, topic = 'weather-' + key;
    const data = await setup(actor, agent, topic);
    const context = await browser.newContext({ viewport:{width, height:phone ? 844 : 1000},
      reducedMotion:'reduce', isMobile:phone, hasTouch:phone, timezoneId:'America/Los_Angeles' });
    try {
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      await run(context, key, topic, phone, origin, data);
    } finally { await context.close(); }
  }
  assert.deepEqual(faults, []);
} finally {
  await browser?.close();
  child.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(out, engine + '.json'), JSON.stringify({ build, results, faults }, null, 2) + '\n');
}

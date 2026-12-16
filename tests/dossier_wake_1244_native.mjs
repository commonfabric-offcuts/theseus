import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const { [engine]: launcher } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const [head, tree] = execFileSync('git', ['show', '-s', '--format=%H %T'], { encoding: 'utf8' }).trim().split(' ');
const report = { head, tree, engine, cases: [] };
let browser;

try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const command = async (kind, args, expected = {}) => {
    const receipt = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target,
      args, expected: { authority: { authority_id: authority.authority_id, authority_epoch: authority.authority_epoch }, ...expected } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const longName = 'Bartholomew Alexander Catherine Montclair';
  await control({ method: 'actor_name', actor_id: agent, name: longName });
  const { workspace } = await api.view('workspace', target);
  const { version } = await command('workspace.member_set', { actor_id: agent, present: true },
    { workspace_revision: workspace.version });
  await command('workspace.coordinator_set', { actor_id: agent }, { workspace_revision: version });

  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browser = browser.version();
  for (const enabled of [true, false]) {
    await command('dossier_wake.set', { enabled });
    for (const width of [1440, 390]) for (const look of ['black', 'paper']) for (const colorScheme of ['light', 'dark']) {
      const key = [enabled ? 'on' : 'off', width, look, colorScheme].join('-');
      if (process.env.THESEUS_WAKE_CASE && !new RegExp(process.env.THESEUS_WAKE_CASE).test(key)) continue;
      const topic = 'wake-' + key;
      const opened = await control({ method: 'navigation_topics', topics: [{ id: topic, title: key, participants: [agent] }] });
      assert.equal(opened[0].status, 'committed', JSON.stringify(opened));
      const phone = width === 390;
      const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone,
        hasTouch: phone, colorScheme, reducedMotion: 'reduce' });
      const sample = { key, pageErrors: [], previewRequests: 0 };
      report.cases.push(sample);
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      const press = locator => phone ? locator.tap() : locator.click();
      let page;
      const open = async url => {
        assert.deepEqual(sample.pageErrors, []);
        const previous = page, opened = await context.newPage();
        page = opened;
        // Reopen with the same stored writing. The retiring page's pending
        // background reads belong to its old document.
        await previous?.close();
        opened.setDefaultTimeout(8000);
        opened.on('pageerror', error => { if (page === opened) sample.pageErrors.push(error.message); });
        opened.on('request', request => {
          try { if (request.postDataJSON()?.name === 'dossier_wake_audience') sample.previewRequests++; } catch {}
        });
        await opened.goto(url);
        await opened.locator('body[data-ready=true]').waitFor();
      };
      try {
        const topicUrl = origin + '/?topic=' + topic;
        await open(topicUrl);
        await press(page.locator('#new-message'));
        let field = page.locator('#inline-writing-body');
        const chip = page.locator('#inline-who-chip');
        await field.waitFor();
        if (enabled) {
          await page.getByRole('button', { name: `To ${longName} · who answers here` }).waitFor();
          sample.initial = await chip.getAttribute('aria-label');
          if (phone) assert.ok(await chip.evaluate(node => {
            const canvas = document.createElement('canvas').getContext('2d');
            canvas.font = getComputedStyle(node).font;
            return getComputedStyle(node).overflowX === 'hidden' && canvas.measureText(node.textContent).width > node.clientWidth;
          }), 'a long agent name is clipped visually but remains in the announced button');
          const before = sample.previewRequests;
          await field.fill('Still writing here');
          await field.pressSequentially(' on this draft');
          assert.equal(sample.previewRequests, before, 'plain typing retains the current recipient preview');
          await press(chip);
          await page.locator('#inline-who-sentence').getByText(/no one is named/).waitFor();
          await press(page.locator('#inline-recipient-everyone'));
          assert.match(await field.inputValue(), /^@everyone\s+Still writing here on this draft$/);
          await page.getByRole('button', { name: /Tell everyone here.*this once/ }).waitFor();
          await page.screenshot({ path: join(out, key + '.png') });
          if (await page.locator('#inline-who-done').isVisible()) await press(page.locator('#inline-who-done'));
          await field.fill('Try @ev');
          const picker = page.getByRole('listbox', { name: 'People to mention' });
          await picker.getByRole('option', { name: /@everyone.*all 2 in this topic, this once/ }).waitFor();
          await field.press('Enter');
          assert.match(await field.inputValue(), /^@everyone\s+Try /);
          await field.fill('The alias is gone.');
          await page.getByRole('button', { name: `To ${longName} · who answers here` }).waitFor();
          if (look === 'black' && colorScheme === 'light') {
            const save = page.waitForResponse(response => {
              try {
                const request = response.request().postDataJSON();
                return request?.kind === 'draft.save' && request.args?.body === '@everyone Kept as a draft.';
              } catch { return false; }
            });
            await field.fill('@everyone Kept as a draft.');
            const kept = await (await save).json();
            assert.equal(kept.status, 'committed', JSON.stringify(kept));
            await open(topicUrl);
            field = page.locator('#inline-writing-body');
            if (!await field.isVisible()) await press(page.locator('#new-message'));
            await page.getByRole('button', { name: /Tell everyone here.*this once/ }).waitFor();
            assert.equal(await field.inputValue(), '@everyone Kept as a draft.');
          }
        } else {
          assert.equal((await chip.innerText()).trim(), 'Everyone here');
          assert.equal(sample.previewRequests, 0);
        }
        const body = '@here One message for the room.\n\n> @everyone is quoted.\n\n```\n@all is code.\n```';
        await field.fill(body);
        assert.equal(await page.locator('#inline-writing-body + .mention-issue:visible').count(), 0);
        const receipt = page.waitForResponse(response => {
          try { return response.request().postDataJSON()?.kind === 'message.send'; } catch { return false; }
        });
        await press(page.locator('#inline-send'));
        const sent = await (await receipt).json();
        assert.equal(sent.status, 'committed', JSON.stringify(sent));
        const source = await control({ method: 'agent_view', actor, name: 'source', args: {
          source_ref: { kind: 'message', id: sent.result.message_id },
        } });
        assert.equal(source.body, body);
        assert.deepEqual(source.addressees, []);
        const emphasized = page.locator(`.message-card[data-id="${sent.result.message_id}"] .message-preview strong`);
        await emphasized.filter({ hasText: '@here' }).waitFor();
        assert.deepEqual(await emphasized.allTextContents(), ['@here']);
        if (enabled && look === 'black' && colorScheme === 'light') {
          const root = opened[0].result.message_id;
          const member = await control({ method: 'agent_message', topic_id: topic, sender: agent, whole_topic: true,
            operation_id: 'dossier-participant-' + key, body: 'An agent wrote publicly in the first dossier.',
            post_args: { reply_to: root, reply_without_quote: 'Synthetic dossier membership.' } });
          assert.equal(member.status, 'committed', JSON.stringify(member));
          await open(topicUrl + '&message=' + root);
          const reply = page.locator('#reader[open] #writing-body');
          await reply.fill('A reply in the existing dossier.');
          await page.getByRole('button', { name: `To ${longName} · in this dossier` }).waitFor();
          await page.keyboard.press('Escape');
          await page.locator('#reader[open]').waitFor({ state: 'hidden' });
          await press(page.locator('#new-message'));
          await page.getByRole('button', { name: `To ${longName} · who answers here` }).waitFor();
        }
        assert.deepEqual(sample.pageErrors, []);
        sample.pass = true;
      } catch (error) {
        sample.error = error.stack;
        await page?.screenshot({ path: join(out, key + '-failure.png') }).catch(() => {});
      } finally {
        await context.close();
      }
    }
  }
  assert.ok(report.cases.every(sample => sample.pass), JSON.stringify(report.cases.filter(sample => !sample.pass)));
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  await writeFile(join(out, 'results.json'), JSON.stringify(report, null, 2) + '\n');
  if (result.code !== 0) throw Error(errors());
}

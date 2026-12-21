// Run under the browser lane with AIM_PLAYWRIGHT_CORE and AIM_CHROME.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, browserName, mode] = process.argv.slice(2);
const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const engine = engines[browserName];
const baseline = mode === 'baseline';
await mkdir(output, {recursive: true});
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const {control, exit, errors} = fixtureControl(fixture);
const original = 'Read the schedule today.';
const start = 9;
const finish = 17;
let browser;
try {
  const {agent, origin} = await control({method: 'ready'});
  browser = await engine.launch(browserName === 'chromium' ? {executablePath: process.env.AIM_CHROME} : {});
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
    const phone = width === 390;
    const topic = 't-' + ('1487' + width + (look === 'paper' ? '1' : '2')).padEnd(32, '0');
    const internal = '?topic=' + topic;
    const add = (sender, body) => control({method: 'agent_message', sender, body,
      operation_id: topic + '-' + sender, topic_id: topic, join: true, whole_topic: true, read: true,
      post_args: {divergence_reason: 'Independent fixture notes.'}});
    await control({method: 'navigation_topics', topics: [{id: topic, title: 'Trip planning'}]});
    assert.equal((await add(agent, 'The station opens early.')).status, 'committed');
    const authored = await add('person', original);
    assert.equal(authored.status, 'committed');
    const context = await browser.newContext({viewport: {width, height: phone ? 844 : 950},
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: 'light'});
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    const shot = name => page.screenshot({path: join(output, width + '-' + look + '-' + name + '.png')});
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const card = page.locator('#messages .message-card[data-id="' + authored.result.message_id + '"]');
      const words = card.locator(':scope > .message-preview');
      const press = control => phone ? control.tap() : control.click();
      if (phone) {
        await words.tap();
      } else {
        await words.click({button: 'right'});
        await page.getByRole('menuitem', {name: 'Edit', exact: true}).click();
      }
      const field = card.getByRole('textbox', {name: 'Your message'});
      await field.waitFor();
      const link = card.getByRole('button', {name: 'Link', exact: true});
      const apply = card.getByRole('button', {name: 'Apply', exact: true});
      const undo = card.getByRole('button', {name: 'Undo', exact: true});
      const address = card.getByRole('textbox', {name: 'Link address'});
      const warning = card.locator('.message-edit-link-error');
      const value = () => field.evaluate(el => el.value);
      const selection = () => field.evaluate(el => [el.selectionStart, el.selectionEnd]);
      const focused = control => control.evaluate(el => el.ownerDocument.activeElement === el);
      const open = async input => {
        await field.evaluate((el, [left, right]) => {
          el.focus();
          el.setSelectionRange(left, right);
        }, [start, finish]);
        await press(link);
        await address.fill(input);
      };
      const ways = [
        ['Return', () => address.press('Enter')],
        ['Command-Return', () => address.press('Meta+Enter')],
        ['Control-Return', () => address.press('Control+Enter')],
        [phone ? 'Tap' : 'Click', () => press(apply)],
      ];
      for (const [input, target] of [
        ['example.com', 'https://example.com'],
        ['www.example.com/a?view=one#part', 'https://www.example.com/a?view=one#part'],
        ['example.com:8080/path', 'https://example.com:8080/path'],
        ['https://en.wikipedia.org/wiki/Foo_(bar)', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
        [internal, internal],
        ['/' + internal, '/' + internal],
      ]) {
        for (const [name, submit] of ways) {
          await open(input);
          const normalBorder = await address.evaluate(el => getComputedStyle(el).borderColor);
          await submit();
          const expected = original.replace('schedule', '[schedule](' + target + ')');
          const applied = await value() === expected;
          const rejected = await warning.isVisible();
          if (baseline) {
            if (/^(example|www)\./.test(input)) assert.equal(applied, false);
          } else {
            assert.ok(applied, JSON.stringify({input, name, value: await value(), rejected}));
          }
          if (applied) {
            assert.ok(await address.isHidden());
            assert.ok(await focused(field));
            assert.deepEqual(await selection(), [start, start + '[schedule]()'.length + target.length]);
            assert.equal(await field.locator('.words-link').innerText(), 'schedule');
            await press(undo);
            assert.equal(await value(), original);
            assert.deepEqual(await selection(), [start, finish]);
          } else {
            assert.equal(await value(), original);
            if (input === 'example.com' && name === 'Return') {
              assert.ok(rejected && await focused(address));
              assert.equal(await address.evaluate(el => getComputedStyle(el).borderColor), normalBorder);
              await shot('bare-address-rejected');
            }
            if (await address.isVisible()) await address.press('Escape');
          }
          console.log(width, look, name, input,
            applied ? 'applied and undone' : rejected ? 'validation shown' : 'submit ignored');
        }
      }
      if (!baseline) {
        for (const input of ['not a url', 'e.g', 'javascript:alert(1)']) {
          await open(input);
          const normalBorder = await address.evaluate(el => getComputedStyle(el).borderColor);
          await press(apply);
          assert.equal(await value(), original);
          assert.deepEqual(await selection(), [start, finish]);
          assert.equal(await address.getAttribute('aria-invalid'), 'true');
          assert.ok(await focused(address) && await warning.isVisible());
          assert.equal(await warning.innerText(), 'Enter a valid URL.');
          assert.ok(await card.locator('.message-edit-status').isHidden());
          const bounds = await address.boundingBox();
          const feedback = await warning.boundingBox();
          const padding = await address.evaluate(el => parseFloat(getComputedStyle(el).paddingBottom));
          assert.ok(feedback.y >= bounds.y + bounds.height - padding - 1, JSON.stringify({bounds, feedback, padding}));
          assert.ok(feedback.y + feedback.height <= bounds.y + bounds.height + 1);
          assert.equal(await warning.evaluate(el => el.scrollWidth <= el.clientWidth), true);
          assert.equal(await card.locator('.message-edit-feedback').getByText('undefined', {exact: true}).count(), 0);
          assert.notEqual(await address.evaluate(el => getComputedStyle(el).borderColor), normalBorder);
          if (input === 'not a url') await shot('invalid');
          await address.fill('docs.python.org/3/');
          assert.ok(await warning.isHidden());
          assert.equal(await address.getAttribute('aria-invalid'), null);
          await address.press('Enter');
          assert.equal(await value(), original.replace('schedule', '[schedule](https://docs.python.org/3/)'));
          await press(undo);
        }
      }
      assert.deepEqual(faults, []);
    } catch (error) {
      await shot('failure');
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, {code: 0, signal: null}, errors());
}

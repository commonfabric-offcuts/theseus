// Run from the checkout under test with an output directory and chromium or webkit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, {recursive: true});
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'message-edit-marks.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const {control, exit} = fixtureControl(fixture);
const cases = [], failures = [];
let browser;

// The form replaces the tools visually. Their panel and line colors are the
// local reference, including on dark cards inside a light browser.
function measure(input) {
  const form = input.form;
  const tools = getComputedStyle(form.previousElementSibling);
  const style = getComputedStyle(input);
  const error = form.querySelector('[role=alert]');
  const [apply, cancel] = form.querySelectorAll('button');
  const rect = el => el.getBoundingClientRect();
  const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
  const box = rect(input), warning = rect(error);
  return {
    fill: style.backgroundColor, panel: tools.backgroundColor,
    border: style.borderColor, line: tools.borderColor,
    focused: document.activeElement === input, height: box.height,
    contentBottom: box.bottom - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth),
    warningTop: warning.top, warningBottom: warning.bottom, bottom: box.bottom,
    fits: error.scrollWidth <= error.clientWidth,
    gap: rect(apply).left - box.right - ring,
    controls: [apply, cancel].map(button => [rect(button).width, rect(button).height]),
    contained: box.left >= rect(form).left - 0.5 && rect(apply).right <= rect(cancel).left &&
      rect(cancel).right <= Math.min(rect(form).right, innerWidth) + 0.5
  };
}

try {
  const {origin, agent} = await control({method: 'ready'});
  browser = await playwright[engine].launch({
    executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT
  });
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390, item = 'hike-' + width + '-' + look;
    const topic = 'trip-' + item;
    const created = await control({method: 'agent_page', topic_id: 't1', item_id: item, operation_id: item,
      title: 'Trail notes', body: '## Morning walk\n\nBring water for the hike.'});
    assert.equal(created.status, 'committed');
    await control({method: 'navigation_topics', topics: [{id: topic, title: 'Day trip'}]});
    const post = async (sender, body) => {
      const result = await control({method: 'agent_message', sender, topic_id: topic,
        operation_id: topic + '-' + sender, join: true, whole_topic: true, read: true, body,
        post_args: {divergence_reason: 'Two notes about the trail.'}});
      assert.equal(result.status, 'committed');
      return result.result.message_id;
    };
    await post(agent, 'The trail opens at eight.');
    const id = await post('person', 'Bring water for the hike.');
    const context = await browser.newContext({viewport: {width, height: phone ? 844 : 900},
      isMobile: phone, hasTouch: phone, colorScheme: process.env.AIM_COLOR_SCHEME ?? 'light', reducedMotion: 'reduce'});
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => failures.push(error.message));
    const press = button => phone ? button.tap() : button.click();
    async function check(view, host, field) {
      const key = [engine, width, look, view].join('-');
      console.log(key);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const toolbar = host.locator('.message-edit-toolbar:visible');
      const value = () => field.evaluate(el => el.value);
      const original = await value(), start = original.indexOf('water');
      assert.ok(start >= 0);
      await field.evaluate((el, start) => { el.focus(); el.setSelectionRange(start, start + 5); }, start);
      await press(toolbar.getByRole('button', {name: 'Link', exact: true}));
      const address = toolbar.getByRole('textbox', {name: 'Link address'});
      const alert = toolbar.getByRole('alert');
      const shot = stage => page.screenshot({path: out + '/' + key + '-' + stage + '.png'});
      await address.fill('not a URL');
      await address.press('Enter');
      assert.equal(await address.getAttribute('aria-invalid'), 'true');
      assert.equal(await address.getAttribute('aria-describedby'), await alert.getAttribute('id'));
      assert.equal(await alert.innerText(), 'Enter a valid URL.');
      assert.ok(await alert.isVisible());
      assert.equal(await value(), original);
      const invalid = await address.evaluate(measure);
      await shot('invalid');
      const url = 'https://example.org/water';
      await address.fill(url);
      assert.ok(await alert.isHidden());
      assert.equal(await address.getAttribute('aria-invalid'), null);
      const valid = await address.evaluate(measure);
      await shot('valid');
      cases.push({key, invalid, valid});
      for (const [name, state] of Object.entries({invalid, valid})) {
        if (!state.focused || state.fill !== state.panel || state.height > 44.5 || state.gap <= 0 || !state.contained ||
            (phone && (state.height < 44 || state.controls.some(([w, h]) => w < 44 || h < 44)))) {
          failures.push(key + ' ' + name + ' field or buttons');
        }
      }
      if (valid.border !== valid.line || !invalid.fits || invalid.warningTop <= invalid.contentBottom ||
          invalid.warningBottom >= invalid.bottom) {
        failures.push(key + ' warning or border');
      }
      assert.deepEqual(invalid.controls, valid.controls);
      await press(toolbar.getByRole('button', {name: 'Apply'}));
      await address.waitFor({state: 'hidden'});
      assert.equal(await value(), original.replace('water', '[water](' + url + ')'));
      await press(toolbar.getByRole('button', {name: 'Undo', exact: true}));
      assert.equal(await value(), original);
    }
    await page.goto(origin + (phone ? '/?topic=t1&page=' : '/?cards=') + item);
    await verifyPencilBuild(page, build);
    const host = page.locator(phone ? '#notebook-sheet-dialog[open]' : '#deck-page');
    const text = host.locator('.notebook-text');
    await text.getByText('Bring water for the hike.').first().waitFor();
    await press(text);
    await check('Text', host, text);
    await press(host.locator('.notebook-editor-actions:visible [data-act=done]'));
    await press(host.locator('.notebook-views').getByRole('button', {name: 'Cards'}));
    await press(host.locator('.deck-title').first());
    await check('Cards', host, host.locator('.deck-editor'));
    await press(host.locator('.notebook-editor-actions:visible [data-act=done]'));
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    const card = page.locator('#messages .message-card[data-id="' + id + '"]');
    const words = card.locator(':scope > .message-preview');
    if (phone) await words.tap({position: {x: 16, y: 10}});
    else {
      await words.click({button: 'right'});
      await page.getByRole('menuitem', {name: 'Edit', exact: true}).click();
    }
    await check('Message', card, card.getByRole('textbox', {name: 'Your message'}));
    await context.close();
  }
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(out + '/' + engine + '.json', JSON.stringify({build, cases, failures}, null, 2));
}

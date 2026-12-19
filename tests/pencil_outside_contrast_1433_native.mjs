// Run from the checkout under test with AIM_PLAYWRIGHT_CORE and WebKit installed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });

function contrast(ink, fill) {
  const luminance = color => {
    assert.match(color, /^rgb\(\d+, \d+, \d+\)$/);
    const [r, g, b] = color.match(/\d+/g).map(n => n / 255)
      .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
  };
  const [dark, light] = [ink, fill].map(luminance).sort((a, b) => a - b);
  return (light + .05) / (dark + .05);
}

const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/outside_agent_1226.py']);
const { control, exit, errors } = fixtureControl(fixture);
const rows = [];
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { id } = await control({ method: 'outside_invite', serial: 1 });
  await control({ method: 'outside_connect', agent_id: id });
  browser = await webkit.launch();
  for (const look of ['black', 'paper', 'bookends']) for (const colorScheme of ['light', 'dark']) {
    for (const width of [320, 390, 1280]) {
      const phone = width < 761, key = [look, colorScheme, width].join('-');
      const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme,
        isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
      page.setDefaultTimeout(5000);
      try {
        if (look !== 'bookends') await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.dataset.look || 'bookends'), look);
        const press = button => phone ? button.tap() : button.click();
        if (phone) await press(page.locator('#phone-note'));
        await press(page.locator('#inline-kind-message'));
        await press(page.locator('#inline-who-chip'));
        if (phone) await press(page.locator('#inline-recipient-open'));
        const host = page.locator('#inline-recipient-chips');
        await host.locator('button[data-name="' + id + '"]').waitFor();
        // Simulate a selected agent becoming unavailable. Use the same renderer as Pencil and Reader.
        await host.evaluate(async (host, id) => {
          const { paintAddress } = await import('/people.mjs');
          const draw = named => paintAddress(host, document.querySelector('#inline-recipient-input'), {
            people: [], named, nameOf: () => 'Gideon agent 1',
            outsidePerson: () => ({ outside: true, outside_owner: 'Gideon’s' }),
            reach: () => ({ reachable: false, disabled: true }), remove: () => draw([]),
          });
          draw([id]);
        }, id);
        const chip = host.getByRole('group', { name: 'Gideon agent 1 · OUTSIDE · Gideon’s agent', exact: true });
        await chip.getByText('switched off').waitFor();
        const remove = chip.getByRole('button', { name: 'Remove Gideon agent 1', exact: true });
        for (const state of ['rest', 'hover']) {
          if (state === 'hover') await remove.hover();
          else await page.mouse.move(2, 2);
          const colors = await chip.evaluate(node => {
            const style = selector => getComputedStyle(node.querySelector(selector));
            const fill = getComputedStyle(node).backgroundColor, button = style('button');
            return { fill, name: style('.recipient-name').color, owner: style('.outside-owner').color,
              tag: style('.outside-tag').color, remove: button.color, hover: node.querySelector('button').matches(':hover'),
              removeFill: button.backgroundColor === 'rgba(0, 0, 0, 0)' ? fill : button.backgroundColor };
          });
          assert.equal(colors.hover, state === 'hover', key);
          rows.push({ key, state, ...colors, nameRatio: contrast(colors.name, colors.fill),
            ownerRatio: contrast(colors.owner, colors.fill), removeRatio: contrast(colors.remove, colors.removeFill) });
          await page.screenshot({ path: join(output, key + '-' + state + '.png') });
        }
        await press(remove);
        await chip.waitFor({ state: 'detached' });
      } finally {
        await page.close();
      }
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(output, 'contrast.json'), JSON.stringify(rows, null, 2));
  assert.equal(ended.code, 0, errors());
}
assert.equal(rows.length, 36);
for (const row of rows) {
  assert.ok(Math.min(row.nameRatio, row.ownerRatio, row.removeRatio) >= 4.5, JSON.stringify(row));
  if (row.fill === 'rgb(255, 244, 217)') {
    assert.equal(row.name, row.tag);
    assert.equal(row.remove, row.tag);
  }
}
console.log('Passed 36 rest and hover checks and 18 removals');

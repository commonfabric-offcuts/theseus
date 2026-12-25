import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, comparison] = process.argv.slice(2);
assert.ok(output, 'provide a directory for the native evidence');
assert.ok(!comparison || comparison === '--other-looks', 'the control can run with --other-looks');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const { control, exit, errors } = fixtureControl(child);
const results = [];
const charcoal = 'rgb(27, 27, 27)';
const selected = 'rgb(38, 38, 38)';
const ink = 'rgb(236, 236, 236)';
const gold = 'rgb(240, 207, 142)';
const clear = 'rgba(0, 0, 0, 0)';
const ring = /rgb\(236, 236, 236\) 0px 0px 0px 1.5px inset/;

function style(locator) {
  return locator.evaluate(node => {
    const { backgroundColor, color, borderColor, borderTopWidth, boxShadow } = getComputedStyle(node);
    const underline = getComputedStyle(node, '::after');
    const { width, height } = node.getBoundingClientRect();
    return { backgroundColor, color, borderColor, borderTopWidth, boxShadow, width, height,
      underline: { height: underline.height, backgroundColor: underline.backgroundColor } };
  });
}

async function headerTabs(tabs, black) {
  const on = await style(tabs.getByRole('tab', { selected: true }));
  const off = await style(tabs.getByRole('tab', { selected: false }));
  if (!black) return { on, off };
  assert.equal(on.color, ink, 'selected topic tab ink');
  assert.equal(off.color, 'rgb(142, 142, 142)', 'unselected topic tab ink');
  for (const tab of [on, off]) {
    assert.equal(tab.backgroundColor, clear, 'topic tabs are transparent');
    assert.equal(tab.borderTopWidth, '0px', 'topic tabs have no border');
  }
  assert.deepEqual(on.underline, { height: '2px', backgroundColor: ink });
  return { on, off };
}

function checkOtherTab(on, off) {
  assert.equal(on.backgroundColor, selected, 'selected tab has a charcoal fill');
  assert.equal(on.color, ink, 'selected tab ink');
  assert.equal(on.borderTopWidth, '1px', 'selected tab edge width');
  assert.equal(on.borderColor, 'rgb(115, 115, 115)', 'selected tab edge colour');
  assert.equal(off.backgroundColor, clear, 'unselected tab is transparent');
}

async function scrollToHeader(page) {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForFunction(() => window.scrollY === 0 &&
    document.querySelector('.topic-header-bar:not([data-pinned])'));
}

try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'desktop-topic-header' });
  await control({ method: 'desktop-header-ask', actor: 'agent-a', words: 'Review the workshop plan?' });
  const looks = comparison ? ['paper', 'bookends'] : ['black', 'paper', 'bookends'];
  for (const look of looks) {
    for (const colorScheme of ['light', 'dark']) {
      for (const width of [390, 1280]) {
        const phone = width === 390;
        const black = look === 'black';
        const label = [look, colorScheme, width].join('-');
        const page = await browser.newPage({ viewport: { width, height: 870 }, colorScheme,
          hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', deviceScaleFactor: 1 });
        const faults = [];
        page.on('pageerror', error => faults.push(error.message));
        page.setDefaultTimeout(10000);
        try {
          await page.addInitScript(look => {
            if (look !== 'bookends') localStorage.setItem('theseus-look', look);
            localStorage.setItem('theseus-agent-pills', 'grey');
            localStorage.setItem('theseus-agent-cards', 'grey');
            localStorage.setItem('theseus-type', 'editorial');
            localStorage.setItem('theseus-agent-colors', 'vivid');
            localStorage.setItem('theseus-light-colour', 'darker');
          }, look);
          await page.goto(origin + '/?topic=t1');
          await page.locator('body[data-ready=true]').waitFor();
          const bar = page.locator('.topic-header-bar').getByRole('tablist');
          const feed = bar.getByRole('tab', { name: 'Feed', exact: true });
          const agents = bar.getByRole('tab', { name: /^Agents/ });
          const chip = page.locator(phone ? '#phone-for-you' : '.topic-header-wait');
          const pencil = page.locator('#new-message');
          const activate = button => phone ? button.tap() : button.click();
          const shot = name => page.screenshot({ path: join(output, label + '-' + name + '.png') });
          await chip.waitFor();
          await scrollToHeader(page);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
          const feedTabs = await headerTabs(bar, black);
          const chipStyle = await style(chip);
          if (black) assert.equal(chipStyle.color, gold, 'For you chip ink');
          const controls = [];
          if (phone) {
            for (const id of ['#rail-open', '#phone-note', '#new-message', '#things-open']) {
              const control = await style(page.locator(id));
              assert.equal(control.width, 44);
              assert.equal(control.height, 44);
              if (black) assert.equal(control.backgroundColor, charcoal, id + ' surface');
              controls.push(control);
            }
            const pencilStyle = await style(pencil);
            if (black) {
              assert.equal(pencilStyle.color, ink);
              assert.match(pencilStyle.boxShadow, ring);
            } else {
              assert.equal(pencilStyle.backgroundColor, 'rgb(95, 174, 150)', 'other looks keep their green pencil');
            }
          }
          await shot('feed');
          await activate(agents);
          await page.locator('body[data-topic-agents] #team-page').waitFor();
          await scrollToHeader(page);
          const agentsTabs = await headerTabs(bar, black);
          await shot('agents');
          await activate(feed);
          await page.locator('body:not([data-topic-agents]) #messages').waitFor();
          await activate(pencil);
          const sheet = page.locator('#new-message-sheet[open]');
          const dossier = sheet.locator('#inline-kind-message[aria-selected=true]');
          await dossier.waitFor();
          const writing = sheet.locator('#inline-writing-body');
          if (black) {
            await writing.clear();
            await sheet.locator('#inline-send:disabled').waitFor();
            await shot('writing-disabled');
          }
          await writing.fill('Drafting the next workshop note.');
          const writingTab = await style(dossier);
          const unselectedWritingTab = await style(sheet.locator('#inline-kind-note-card'));
          const send = await style(sheet.locator('#inline-send'));
          if (black) {
            checkOtherTab(writingTab, unselectedWritingTab);
            assert.equal(send.backgroundColor, charcoal);
            assert.equal(send.color, ink);
            assert.match(send.boxShadow, ring);
            if (phone) assert.equal((await style(pencil)).backgroundColor, selected, 'expanded pencil surface');
          }
          await shot('writing');
          let outcomeTabs;
          if (phone) {
            await page.goto(origin + '/?workspace=w1');
            const tabs = page.getByRole('tablist', { name: 'This outcome' });
            await tabs.waitFor();
            const topics = tabs.locator('#outcome-tab-topics');
            const agents = tabs.locator('#outcome-tab-agents');
            await agents.waitFor();
            outcomeTabs = { on: await style(topics), off: await style(agents) };
            if (black) checkOtherTab(outcomeTabs.on, outcomeTabs.off);
            await activate(agents);
            await tabs.locator('#outcome-tab-agents[aria-selected=true]').waitFor();
            if (black) checkOtherTab(await style(agents), await style(topics));
            await shot('outcome');
          }
          assert.deepEqual(faults, []);
          results.push({ look, colorScheme, width, feedTabs, agentsTabs, chip: chipStyle, controls, writingTab,
            unselectedWritingTab, send, outcomeTabs });
        } finally {
          await page.close();
        }
      }
    }
  }
} finally {
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');

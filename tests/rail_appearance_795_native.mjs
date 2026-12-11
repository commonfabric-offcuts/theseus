import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output);
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
const palettes = {
  strong: [['red', '#e5484d'], ['orange', '#f08c3a'], ['yellow', '#e2b45f'], ['green', '#3fbf7f'],
    ['blue', '#4c9aff'], ['violet', '#9b7cff'], ['white', '#ededed']],
  soft: [['salmon', '#f2937a'], ['apricot', '#f4b27e'], ['butter', '#ead08a'], ['sage', '#9fd0b5'],
    ['sky', '#a3c6f0'], ['lavender', '#bfaef0'], ['white', '#ededed']],
};
const rgb = hex => 'rgb(' + hex.slice(1).match(/../g).map(channel => parseInt(channel, 16)).join(', ') + ')';
const select = (page, name, value) => page.locator(`.rail-foot [data-switch="${name}"] button[data-value="${value}"]`);
const setting = (page, name) => page.locator(`.rail-foot [data-switch="${name}"]`);
const paint = locator => locator.evaluate(node => {
  const style = getComputedStyle(node);
  return [style.backgroundColor, style.color];
});
const viewport = width => ({ width, height: 844 });
function navigation(page, origin, phone, errors, cancelledReads) {
  let leaving = false;
  page.on('pageerror', error => {
    const message = error.stack?.split('\n')[0] ?? error.message;
    // WebKit can surface an aborted fixture read as a CORS error while its
    // document unloads. Retain the diagnostic and check active-page errors.
    if (phone && leaving && message === `Fetch API cannot load ${origin}/api/view due to access control checks.`) {
      cancelledReads.push(message);
    } else errors.push(error.message);
  });
  return async (url, showRail = false) => {
    leaving = true;
    try {
      await page.goto(url);
      await page.locator('body[data-ready=true]').waitFor();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(done)));
    } finally {
      leaving = false;
    }
    if (showRail) await page.locator('#rail-open').tap();
  };
}
const installSample = (page) => page.evaluate(() => {
  const sample = document.createElement('div');
  sample.id = 'appearance-sample';
  sample.hidden = true;
  sample.innerHTML = `
    <span class="person-pill agent-pill agent-rose">Agent</span>
    <span class="person-pill own-pill">You</span>
    <div class="reply-stack agent-rose" data-color="agent" data-agent-tint>
      <article class="message-card agent-card agent-rose" data-read>
        <header class="message-author"><span class="author-name">Agent</span></header>
      </article>
    </div>
    <button class="reply-echo agent-rose" data-color="agent" data-agent-tint>
      <span class="reply-echo-author">Agent</span>
    </button>
    <button class="reply-echo agent-rose" data-color="agent">
      <span class="reply-echo-author">Person</span>
    </button>
    <article class="message-card plain-card" data-read><span class="muted">Read</span></article>
    <div class="message-pane reading-pane neutral-pane">
      <div class="reader-end"><button class="end-step">Previous</button></div>
    </div>
    <div class="message-pane reading-pane agent-pane agent-rose">
      <div class="reader-end"><button class="end-step">Previous</button></div>
    </div>
    <span class="chip">Chip</span><span class="unread-count">3</span>
    <button role="tab" aria-selected="true">Selected tab</button><button role="tab">Other tab</button>
    <button class="primary compose-send">Send</button>
    <a class="health-link red">Health · attention</a><a class="health-link">Health</a>
    <p class="one-line-state"><a>Retry</a></p>`;
  document.body.append(sample);
});

async function measure(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const foot = document.querySelector('.rail .rail-foot');
    const pad = foot.getBoundingClientRect();
    const swatches = [...foot.querySelectorAll('.highlight-swatch')];
    const visible = [foot, ...foot.querySelectorAll(':scope > :not([hidden]), .look-switch:not([hidden]), .look-switch:not([hidden]) button')];
    const healthLink = foot.querySelector('.health-link');
    const healthFits = healthLink.scrollWidth <= healthLink.clientWidth + 1;
    const extent = Math.max(...visible.map(el => el.getBoundingClientRect().right)) - pad.left;
    const style = (selector, pseudo) => getComputedStyle(document.querySelector(selector), pseudo);
    const sample = (selector, pseudo) => style('#appearance-sample ' + selector, pseudo);
    // color-mix() may serialize the same byte channels as color(srgb ...)
    // while a literal fill serializes as rgb().
    const displayRgb = color => {
      const channels = color.match(/^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)\)$/)?.slice(1);
      return channels ? 'rgb(' + channels.map(value => Math.round(Number(value) * 255)).join(', ') + ')' : color;
    };
    const fill = selector => displayRgb(sample(selector).backgroundColor);
    const colors = selector => [fill(selector), displayRgb(sample(selector).color)];
    const head = getComputedStyle(root);
    const [highlight, ink, text, soft] = ['--highlight', '--highlight-ink', '--highlight-text', '--highlight-soft']
      .map(name => head.getPropertyValue(name).trim());
    return {
      label: foot.querySelector('.highlight-palette-label').textContent,
      order: [...foot.querySelectorAll('div[data-switch], span[data-switch]')].slice(0, 4).map(el => el.dataset.switch),
      selected: swatches.findIndex(el => el.getAttribute('aria-pressed') === 'true'),
      swatchesUnpainted: swatches.every(el => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)'),
      palette: swatches.map(el => [el.dataset.highlight, getComputedStyle(el, '::before').backgroundColor]),
      geometry: [swatches[0].offsetWidth, getComputedStyle(swatches[0], '::before').width,
        getComputedStyle(swatches.find(el => el.getAttribute('aria-pressed') === 'true'), '::before').outlineWidth,
        swatches.at(-1).offsetLeft - swatches.at(-2).offsetLeft - swatches.at(-2).offsetWidth],
      extent, healthFits,
      highlight, ink, text, soft,
      middle: style('main#main').backgroundColor,
      rail: style('.rail').backgroundColor,
      page: style('body').backgroundColor,
      pill: colors('.agent-pill'),
      own: colors('.own-pill'),
      author: colors('.author-name'),
      folder: fill('.reply-stack'),
      agentEcho: [fill('.reply-echo[data-agent-tint]'), colors('.reply-echo[data-agent-tint] .reply-echo-author')],
      personEcho: [fill('.reply-echo:not([data-agent-tint])'), colors('.reply-echo:not([data-agent-tint]) .reply-echo-author')],
      card: fill('.message-card.agent-card'),
      readCard: [fill('.plain-card'), sample('.plain-card .muted').color],
      neutralPane: [fill('.neutral-pane'), sample('.neutral-pane .end-step').color],
      agentPane: [fill('.agent-pane'), sample('.agent-pane .end-step').color,
        sample('.agent-pane').getPropertyValue('--agent-deep').trim()],
      chip: [fill('.chip'), sample('.chip').borderTopColor],
      count: colors('.unread-count'),
      selectedTab: colors('[role=tab][aria-selected=true]'),
      tab: fill('[role=tab]:not([aria-selected])'),
      send: colors('.compose-send'),
      health: [sample('.health-link.red').color, sample('.health-link.red', '::before').content,
        sample('.health-link:not(.red)', '::before').content, sample('.one-line-state a', '::before').content],
      error: sample('.one-line-state a').color,
    };
  });
}

await mkdir(output, { recursive: true });
try {
  const { origin } = await control({ method: 'ready' });
  const url = origin + '/?topic=t1';
  for (const [width, driver] of [[1280, chromium], [390, webkit]]) {
    const phone = width === 390;
    const browser = await driver.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      for (const colorScheme of ['dark', 'light']) {
        const label = width + '-' + colorScheme;
        const page = await browser.newPage({ viewport: viewport(width), hasTouch: phone, colorScheme, reducedMotion: 'reduce' });
        const click = locator => phone ? locator.tap() : locator.click();
        const pageErrors = [];
        const cancelledReads = [];
        const measurements = [];
        report.push({ label, pageErrors, cancelledReads, measurements });
        const open = navigation(page, origin, phone, pageErrors, cancelledReads);
        try {
          await open(url, phone);
          await installSample(page);
          await select(page, 'look', 'black').waitFor({ timeout: 8000 });
          const initial = await measure(page);
          assert.equal(initial.highlight, '#e2b45f');
          assert.equal(initial.selected, 2);
          assert.deepEqual(initial.order, ['look', 'agentPills', 'highlight', 'agentCards']);
          assert.deepEqual(initial.geometry, [phone ? 24 : 20, '14px', '2px', 6]);
          assert.ok(initial.extent <= 230, label + ' rail extent ' + initial.extent);
          const healthRed = initial.health[0];
          if (!phone) {
            await select(page, 'highlight', 2).focus();
            await page.keyboard.press('Tab');
            assert.equal(await page.locator('.highlight-swatch:focus').getAttribute('aria-label'), 'Green');
            await page.keyboard.press('Space');
            assert.equal(await select(page, 'highlight', 3).getAttribute('aria-pressed'), 'true');
            await select(page, 'highlight', 2).press('Enter');
            assert.equal(await select(page, 'highlight', 2).getAttribute('aria-pressed'), 'true');
          }
          for (const look of ['', 'paper', 'black']) {
            await click(select(page, 'look', look));
            assert.equal(await setting(page, 'bench').isVisible(), look !== 'black');
            for (const vivid of ['', 'vivid']) {
              await click(select(page, 'agentColors', vivid));
              let coloredCard;
              for (const cards of ['', 'grey']) {
                await click(select(page, 'agentCards', cards));
                let inColor;
                for (const pills of ['', 'grey']) {
                  await click(select(page, 'agentPills', pills));
                  const family = pills ? 'soft' : 'strong';
                  const options = palettes[family];
                  const choose = async index => {
                    await click(select(page, 'highlight', index));
                    const picked = await measure(page);
                    const [name, hex] = options[index];
                    assert.equal(picked.selected, index);
                    assert.ok(picked.swatchesUnpainted, label + ' swatch buttons stay transparent');
                    assert.equal(picked.highlight, hex);
                    assert.equal(picked.ink, name === 'red' ? '#fff' : '#1b1404');
                    assert.match(picked.text, /^#[0-9a-f]{6}$/);
                    assert.match(picked.soft, /^#[0-9a-f]{6}$/);
                    const warm = ['red', 'orange', 'salmon', 'apricot'].includes(name);
                    assert.equal(picked.health[1].includes('⚠'), warm);
                    assert.equal(picked.health[2], 'none');
                    assert.equal(picked.health[3].includes('⚠'), warm);
                    if (warm) assert.equal(picked.error, picked.health[0]);
                    assert.equal(picked.health[0], look === 'black' ? rgb('#ff8a80') : healthRed);
                    return picked;
                  };
                  const before = await measure(page);
                  assert.equal(before.selected, inColor?.selected ?? before.selected);
                  assert.deepEqual(before.palette, options.map(([name, hex]) => [name, rgb(hex)]));
                  assert.match(before.label, pills ? /Soft · with grey pills/ : /Strong · with agent pills/);
                  let picked;
                  for (const index of options.keys()) picked = await choose(index);
                  measurements.push({ look, vivid, cards, pills, ...picked });
                  if (pills) {
                    assert.deepEqual(picked.pill, look === 'black' ? [rgb('#2a2a2a'), rgb('#e6e6e6')] : [rgb('#323c3f'), rgb('#e0e8e5')]);
                    assert.deepEqual(picked.author, picked.pill);
                    assert.deepEqual(picked.agentEcho[1], picked.pill);
                    assert.equal(picked.agentEcho[0], inColor.agentEcho[0]);
                    assert.deepEqual([picked.card, picked.folder, picked.own], [inColor.card, inColor.folder, inColor.own]);
                  } else inColor = picked;
                  if (!cards && !pills) coloredCard = picked;
                  assert.deepEqual(picked.personEcho, coloredCard.personEcho);
                  if (cards) {
                    assert.equal(picked.agentEcho[1][0], (pills ? picked.pill : coloredCard.agentEcho[1])[0]);
                    const grey = look === 'black' ? rgb('#181818') : rgb('#252e31');
                    assert.deepEqual([picked.card, picked.folder, picked.agentEcho[0]], [grey, grey, grey]);
                    assert.deepEqual(picked.agentPane.slice(0, 2),
                      (look === 'black' ? ['#222222', '#b3bfbd'] : ['#313a3d', '#b3bfbd']).map(rgb));
                  } else {
                    const grey = look === 'black' ? rgb('#181818') : rgb('#252e31');
                    assert.notEqual(picked.card, grey);
                    assert.notEqual(picked.folder, grey);
                  }
                  if (look === 'black') {
                    assert.deepEqual([picked.page, picked.rail, picked.middle, picked.tab],
                      ['#000000', '#070707', '#101010', '#1b1b1b'].map(rgb));
                    assert.deepEqual(picked.chip, ['#141414', '#2c2c2c'].map(rgb));
                    assert.deepEqual(picked.count, ['#262626', '#d0d0d0'].map(rgb));
                    assert.deepEqual(picked.selectedTab, ['#ececec', '#000000'].map(rgb));
                    assert.deepEqual(picked.send, picked.selectedTab);
                    assert.deepEqual(picked.readCard, ['#000000', '#8e8e8e'].map(rgb));
                    assert.deepEqual(picked.neutralPane, ['#000000', '#8e8e8e'].map(rgb));
                    if (!cards) assert.equal(picked.agentPane[1], rgb('#8e8e8e'));
                  }
                  assert.ok(picked.extent <= 230, label + ' rail extent ' + picked.extent);
                  assert.ok(picked.healthFits, label + ' Health text fits');
                }
              }
            }
          }
          await setting(page, 'highlight').screenshot({ path: join(output, label + '-swatches.png') });
          await page.locator('.rail-foot').screenshot({ path: join(output, label + '-black-soft.png') });
          await page.screenshot({ path: join(output, label + '-black-soft-viewport.png') });
          await click(select(page, 'look', 'paper'));
          await click(select(page, 'agentPills', ''));
          await click(select(page, 'agentCards', ''));
          await page.screenshot({ path: join(output, label + '-paper-strong-viewport.png') });
          await click(select(page, 'agentPills', 'grey'));
          await click(select(page, 'agentCards', 'grey'));
          for (const [look, bench] of [['', 'graphite'], ['paper', 'umber'], ['', 'midnight'], ['paper', '']]) {
            await click(select(page, 'look', look));
            await click(select(page, 'bench', bench));
            await click(select(page, 'look', 'black'));
            await click(select(page, 'highlight', 5));
            await open(url, phone);
            assert.equal(await select(page, 'look', 'black').getAttribute('aria-pressed'), 'true');
            assert.equal(await select(page, 'agentPills', 'grey').getAttribute('aria-pressed'), 'true');
            assert.equal(await select(page, 'agentCards', 'grey').getAttribute('aria-pressed'), 'true');
            assert.equal(await select(page, 'highlight', 5).getAttribute('aria-pressed'), 'true');
            assert.equal(await setting(page, 'bench').isVisible(), false);
            await click(select(page, 'look', look));
            assert.equal(await select(page, 'bench', bench).getAttribute('aria-pressed'), 'true');
          }
          await click(select(page, 'look', 'black'));
          await click(select(page, 'agentCards', ''));
          if (phone) {
            await open(origin + '/?workspace=w1');
            const tabs = page.locator('#outcome-page .outcome-tabs');
            const topics = tabs.getByRole('tab', { name: /^Topics/ });
            const agents = tabs.getByRole('tab', { name: /^Agents/ });
            await topics.waitFor();
            assert.deepEqual(await paint(topics), ['#ececec', '#000000'].map(rgb));
            assert.deepEqual(await paint(agents), ['#1b1b1b', '#ececec'].map(rgb));
            const count = topics.locator('.outcome-tab-count');
            assert.deepEqual(await paint(count), ['#262626', '#d0d0d0'].map(rgb));
            await agents.tap();
            assert.deepEqual(await paint(agents), ['#ececec', '#000000'].map(rgb));
          }
          await open(origin + '/?team=w1');
          const builder = page.locator('#team-page [data-team-actor=agent-a]');
          const builderPill = builder.locator('.person-pill');
          await builderPill.waitFor();
          assert.equal((await paint(builder))[1], rgb('#ececec'));
          assert.deepEqual(await paint(builderPill), ['#2a2a2a', '#e6e6e6'].map(rgb));
          await click(builderPill.getByRole('button', {name: 'Builder', exact: true}));
          const dayPill = page.locator('.agent-day-pill');
          await dayPill.waitFor();
          assert.deepEqual(await paint(dayPill), ['#2a2a2a', '#e6e6e6'].map(rgb));
          assert.deepEqual(pageErrors, []);
        } finally {
          await page.close();
        }
        const blocked = await browser.newPage({ viewport: viewport(width), hasTouch: phone, colorScheme });
        try {
          const blockedErrors = [];
          report.at(-1).blockedErrors = blockedErrors;
          const open = navigation(blocked, origin, phone, blockedErrors, cancelledReads);
          await blocked.addInitScript(() => Object.defineProperty(window, 'localStorage', {
            get() { throw new DOMException('Storage disabled', 'SecurityError'); },
          }));
          await open(url, phone);
          for (const [key, value] of [['look', ''], ['agentPills', ''], ['agentCards', ''], ['highlight', '2']]) {
            assert.equal(await select(blocked, key, value).getAttribute('aria-pressed'), 'true');
          }
          await click(select(blocked, 'look', 'black'));
          assert.equal(await setting(blocked, 'bench').isVisible(), false);
          await open(url, phone);
          assert.equal(await select(blocked, 'look', '').getAttribute('aria-pressed'), 'true');
          assert.deepEqual(blockedErrors, []);
        } finally {
          await blocked.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  assert.equal(errors(), '');
}

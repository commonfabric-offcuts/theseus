import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const { control, exit } = fixtureControl(fixture);
const results = [];
const fill = 'rgb(226, 180, 95)';
const ink = 'rgb(27, 20, 4)';

function contrast(left, right) {
  const luminance = color => {
    const linear = color.match(/\d+/g).slice(0, 3).map(value => {
      const channel = Number(value) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const [dark, light] = [luminance(left), luminance(right)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

await mkdir(output, { recursive: true });
try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'for-you-topic-header' });
  for (const [width, launcher] of [[1280, chromium], [390, webkit]]) {
    const phone = width === 390;
    const browser = await launcher.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      for (const colorScheme of ['light', 'dark']) {
        const label = `${width}-${colorScheme}`;
        const dark = colorScheme === 'dark';
        const text = dark ? 'rgb(240, 207, 142)' : 'rgb(128, 91, 25)';
        const soft = dark ? 'rgb(61, 52, 32)' : 'rgb(255, 244, 217)';
        const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme,
          hasTouch: phone, reducedMotion: 'reduce' });
        page.setDefaultTimeout(10000);
        try {
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          await page.goto(origin + '/?topic=t1');
          await page.locator('body[data-ready=true]').waitFor();
          const trigger = page.locator(phone ? '#phone-for-you' : '.topic-header-wait');
          await trigger.waitFor();
          const shown = await trigger.evaluate((button, onPhone) => {
            const marker = getComputedStyle(button.querySelector(onPhone ? '.for-you-chip-mark' : '.topic-header-wait-mark'));
            return [getComputedStyle(button).color, marker.color, marker.backgroundColor];
          }, phone);
          assert.deepEqual(shown, [text, ink, fill], label + ' topic header');
          await page.screenshot({ path: join(output, label + '-header.png') });

          if (phone) await page.locator('#rail-open').tap();
          const row = page.locator('#outline a[data-topic-id="t-for-you-elsewhere"]');
          const outcome = page.locator('#outline .ol-outcome').filter({ hasText: 'Release work' }).locator('.ol-disclosure');
          if (!await row.isVisible() && await outcome.getAttribute('aria-expanded') === 'false') {
            await (phone ? outcome.tap() : outcome.click());
          }
          const marker = row.locator('.topic-state.mine');
          await marker.waitFor();
          const rail = await marker.evaluate(el => {
            const badge = getComputedStyle(el, '::before');
            return { count: el.textContent, label: el.getAttribute('aria-label'), color: getComputedStyle(el).color,
              border: getComputedStyle(el).borderTopWidth, mark: [badge.content, badge.width, badge.color, badge.backgroundColor],
              titleEnds: el.parentElement.querySelector('.topic-rail-title')?.getBoundingClientRect().right,
              starts: el.getBoundingClientRect().left, ends: el.getBoundingClientRect().right,
              unreadStarts: el.parentElement.querySelector('.unread-count')?.getBoundingClientRect().left,
              background: getComputedStyle(el.closest('.rail')).backgroundColor };
          });
          assert.equal(rail.count, '7', label + ' rail wait count');
          assert.match(rail.label, /7 questions/);
          assert.equal(rail.color, 'rgb(240, 207, 142)', label + ' Bookends rail uses the dark palette');
          assert.ok(contrast(rail.color, rail.background) >= 4.5);
          assert.equal(rail.border, '0px');
          assert.deepEqual(rail.mark, ['"?"', '15px', ink, fill]);
          assert.ok(rail.titleEnds <= rail.starts, label + ' title leaves room for the badge');
          if (rail.unreadStarts !== undefined) assert.ok(Math.abs(rail.unreadStarts - rail.ends) <= 5,
            `${label} wait and unread counters share the trailing edge: ${JSON.stringify(rail)}`);
          await page.screenshot({ path: join(output, label + '-rail.png') });

          // Colours on transient surfaces are checked with their actual stylesheets
          // and small examples of their markup. Dossier marks use the real renderer.
          const styles = await page.evaluate(async () => {
            const { makeDossierListRow, paintDossierListRow } = await import('/dossier-list-row.mjs');
            const sample = document.createElement('div');
            sample.innerHTML = `
              <div id="topic-people"><span class="person-pill"><button class="pill-wait-count">2</button></span></div>
              <span class="row-pill" data-state="waiting">Waiting on you</span>
              <span class="outcome-light" data-light="waiting"></span>
              <span class="unread-count">2</span>
              <div class="reply-stack agent-rose" data-color="agent">
                <span class="stack-new">new</span><span class="stack-fresh">new</span>
              </div>
              <div class="message-window"><span class="message-window-new">new</span></div>
              <span class="message-visit-new">new</span>
              <div class="new-line">New above</div>
              <button class="new-below">↓ 2 new</button><button class="new-above">↑ 2 new</button>
              <a class="health-link red">Health</a><button class="primary">Send</button>`;
            const dossier = makeDossierListRow(document, 'button');
            sample.append(dossier.button);
            document.body.append(sample);
            const style = (el, pseudo) => {
              const value = getComputedStyle(el, pseudo);
              return [value.color, value.backgroundColor];
            };
            const read = (selector, pseudo) => style(sample.querySelector(selector), pseudo);
            paintDossierListRow(dossier, { title: 'Dossier', unread: 21, waits: true });
            const waiting = [dossier.unread.textContent, ...style(dossier.unread)];
            paintDossierListRow(dossier, { title: 'Dossier', unread: 21, waits: false });
            const fresh = [dossier.unread.textContent, style(dossier.unread, '::before')[1], dossier.button.getAttribute('aria-label')];
            const colors = {
              agent: read('.pill-wait-count'), row: read('.row-pill'), light: read('.outcome-light')[1],
              count: read('.unread-count'), current: read('.new-line'), line: read('.new-line', '::before')[1],
              newTags: ['.stack-new', '.stack-fresh', '.message-window-new', '.message-visit-new'].map(selector => read(selector)),
              below: read('.new-below'), above: read('.new-above'), waiting, fresh,
              alert: read('.health-link')[0], send: read('.primary')[1],
            };
            sample.remove();
            return colors;
          });
          const expectedCount = dark ? ['rgb(207, 214, 211)', 'rgb(44, 53, 56)'] : ['rgb(56, 66, 71)', 'rgb(231, 232, 232)'];
          assert.deepEqual(styles.count, expectedCount);
          assert.deepEqual(styles.agent, [ink, fill]);
          assert.deepEqual(styles.row, [text, soft]);
          assert.equal(styles.light, fill);
          assert.equal(styles.current[0], text);
          assert.equal(styles.line, fill);
          assert.deepEqual(styles.newTags.map(tag => tag[0]), [text, text, 'rgb(240, 207, 142)', text]);
          for (const tag of styles.newTags.slice(0, 2)) {
            assert.deepEqual(tag, [text, soft]);
            assert.ok(contrast(...tag) >= 4.5);
          }
          assert.deepEqual(styles.below, [ink, fill]);
          assert.deepEqual(styles.above, [ink, fill]);
          assert.deepEqual(styles.waiting, ['21', ink, fill]);
          assert.deepEqual(styles.fresh, ['', fill, 'Dossier, 21 new']);
          assert.equal(styles.alert, dark ? 'rgb(255, 138, 128)' : 'rgb(180, 35, 24)');
          assert.equal(styles.send, dark ? 'rgb(78, 155, 133)' : 'rgb(35, 105, 94)');
          assert.ok(contrast(...styles.row) >= 4.5);
          assert.ok(contrast(...styles.agent) >= 4.5);
          assert.ok(contrast(...styles.count) >= 4.5);
          assert.deepEqual(errors, []);
          results.push({ label, rail, styles, contrast: { filled: contrast(ink, fill), soft: contrast(text, soft) } });
        } finally { await page.close(); }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ results, fixture: ended }, null, 2));
}

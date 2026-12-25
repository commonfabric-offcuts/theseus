// From the checkout under test: node tests/phone_topic_width_1434_native.mjs OUTPUT webkit|chromium
// Set AIM_PLAYWRIGHT_CORE and, for Chromium, AIM_CHROME.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'webkit'] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const rows = [], failures = [];
let browser;

async function measure(phone) {
  const html = document.documentElement, root = document.querySelector('#inline-composer');
  const sheet = document.querySelector('#new-message-sheet');
  if (!sheet.open) root.scrollIntoView({ block: 'end' });
  html.removeAttribute('data-pan-guard');
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const box = el => {
    const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
    return { left, right, top, bottom, width, height, overflow: el.scrollWidth - el.clientWidth };
  };
  const first = selector => [...document.querySelectorAll(selector)].find(visible);
  const edges = Object.fromEntries(['.topic-header-bar', '.topic-header-tabs', ...(phone ? ['#outline-elsewhere'] : []),
    '#messages > .reply-stack', '#new-message-sheet', '#inline-composer', '#inline-kind']
    .map(selector => [selector, box(first(selector))]));
  const buttons = [...root.querySelectorAll('button')].filter(visible);
  const targets = buttons.map(el => ({ id: el.id, ...box(el) }));
  const tabs = buttons.filter(el => el.parentElement.id === 'inline-kind').map(el => {
    const r = box(el);
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { name: el.textContent.trim(), hit: el.contains(hit), ...r };
  });
  const chip = buttons.find(el => el.matches('.who-chip'));
  const label = box(chip.querySelector('.who-chip-label'));
  const who = box(chip), arrow = getComputedStyle(chip, '::before'), style = getComputedStyle(chip);
  const inset = arrow.position === 'absolute' ? arrow.right : style.paddingRight;
  const caretGap = who.right - parseFloat(style.borderRightWidth) - parseFloat(inset) - parseFloat(arrow.width) - label.right;
  const send = box(buttons.find(el => el.matches('.compose-send')));
  const sign = first('#inline-composer .save-status > [id$="-save-state"]');
  const status = box(sign), field = box(first('#inline-composer textarea'));
  const outside = [...document.querySelectorAll('#main :is(button,a[href],textarea,input,select,[role=button])')]
    .filter(visible).filter(el => box(el).left < 0 || box(el).right > innerWidth).map(el => el.id || el.className);
  const marker = getComputedStyle(sign, '::before');
  const dot = marker.content !== 'none' && marker.display !== 'none' && marker.visibility === 'visible' &&
    parseFloat(marker.width) > 0 && parseFloat(marker.height) > 0 && marker.backgroundColor !== 'rgba(0, 0, 0, 0)';
  const result = { guard: html.hasAttribute('data-pan-guard'), look: html.dataset.look, type: html.dataset.type || 'system',
    width: innerWidth, scrollWidth: html.scrollWidth, coarse: matchMedia('(pointer:coarse)').matches,
    open: sheet.open, mode: root.dataset.kind, edges, outside, targets, tabs, caretGap, who, send, field, status,
    save: sign.dataset.save, dot, recipient: chip.innerText };
  // Exercise both warning layouts without disrupting the fixture's saved draft.
  if (phone && !sheet.open) {
    const original = sign.cloneNode(true);
    result.notices = ['device', 'attention'].map(state => {
      sign.dataset.save = state;
      sign.textContent = 'Your draft is kept on this device until changes can be saved.';
      return { state, detail: box(sign), action: box(buttons.find(el => el.matches('.compose-send'))),
        field: box(first('#inline-composer textarea')) };
    });
    if (original.hasAttribute('data-save')) sign.dataset.save = original.dataset.save;
    else delete sign.dataset.save;
    sign.replaceChildren(...original.childNodes);
  }
  return result;
}

let origin, actor;
async function question(topic_id, sender, body) {
  const result = await control({ method: 'agent_message', topic_id, sender, whole_topic: true, join: true,
    operation_id: '1434-' + topic_id, body, post_args: { intent: 'ask', addressees: [actor],
      divergence_reason: 'Choose a route.', ask_wait: { root_id: null, cover_revision: 0,
        questions: [{ actor_id: actor, text: body, options: [], default: null, reason: 'Choose a route.' }] } } });
  assert.equal(result.status, 'committed', JSON.stringify(result));
}

try {
  const ready = await control({ method: 'ready' });
  ({ origin, actor } = ready);
  const headers = { Authorization: 'Bearer ' + ready.token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch }, steady_dossier_order } =
    await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const setting = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id: ready.instance_id, operation_id: '1434-enable', kind: 'dossier_order.set', target: {},
    args: { enabled: true }, expected: { order_revision: steady_dossier_order.revision, authority: { authority_id, authority_epoch } },
  }) })).json();
  assert.equal(setting.status, 'committed', JSON.stringify(setting));
  await control({ method: 'light_outcome', outcome: 'extra-outcome', title: 'Review', topic: { id: 'extra-topic', title: 'Other area' } });
  await question('extra-topic', ready.agent, 'What is the next step?');
  await control({ method: 'navigation_topics', topics: [{ id: 'topic-width', title: 'Project planning' }] });
  await question('topic-width', 'aim-spec', 'Which trail opens first?');

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, type] of [[390, 'system'], [390, 'terminal'], [1280, 'system']]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => failures.push(error.message));
    await page.addInitScript(([look, type]) => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-type', type === 'system' ? '' : type);
    }, [look, type]);
    const press = selector => phone ? page.locator(selector).tap() : page.locator(selector).click();
    await page.goto(origin + '/?topic=topic-width');
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#outline-elsewhere').waitFor();
    await page.locator('#inline-center-dossier-reply textarea:visible').fill('The east trail is ready.');
    await page.locator('#inline-center-dossier-reply [data-save=saved]:visible').first().waitFor();
    const capture = async (open, mode) => {
      const key = [width, look, type, open ? 'sheet' : 'inline', mode].join('-');
      await page.locator('#inline-composer[data-kind="' + mode + '"]').waitFor();
      const m = await page.evaluate(measure, phone);
      await page.screenshot({ path: join(output, key + '.png') });
      rows.push({ key, ...m });
      const check = (ok, reason) => { if (!ok) failures.push(key + ' ' + reason); };
      check(m.mode === mode && m.open === open && m.look === look && m.type === type, 'wrong state');
      check(!m.guard && m.width === width && m.scrollWidth <= width, 'document width or guard');
      check(m.tabs.map(t => t.name).join(' ') === 'Reply Dossier Note Search Conversation', 'five tabs');
      if (!phone) return;
      check(m.edges['#outline-elsewhere'].height >= 44, 'elsewhere target');
      check(m.coarse && m.targets.every(b => b.width >= 44 && b.height >= 44), 'touch targets');
      check(!m.outside.length, 'offscreen controls ' + m.outside.join(','));
      for (const [name, rect] of Object.entries(m.edges))
        check(rect.width > 0 && rect.left >= 0 && rect.right <= width && rect.overflow <= 1, name);
      const strip = m.edges['#inline-kind'], composer = m.edges['#inline-composer'];
      check(m.tabs.every(t => t.hit && t.left >= strip.left && t.right <= strip.right && t.overflow <= 1), 'tab clipping');
      check(m.caretGap >= 2, 'caret collision');
      check([m.field, m.status, ...m.targets].every(b => b.left >= composer.left && b.right <= composer.right), 'composer bounds');
      if (mode === 'dossier-reply') check(m.save === 'saved' && m.dot && m.recipient.includes('aim-spec'), 'saved named reply');
      for (const { state, detail, action, field } of m.notices || [])
        check(detail.top >= action.bottom && detail.bottom <= field.top && detail.overflow <= 1 &&
          detail.left >= composer.left && detail.right <= composer.right, state + ' save notice');
      if (!open) check(m.who.right <= m.status.left && m.status.right <= m.send.left &&
        m.status.top >= m.send.top && m.status.bottom <= m.send.bottom, 'recipient / save / send order');
    };
    // Re-enter Reply before measuring: the hosted editor must keep its draft and layout.
    await press('#inline-kind-message');
    await press('#inline-kind-dossier-reply');
    await page.locator('#inline-center-dossier-reply [data-save=saved]:visible').first().waitFor();
    assert.equal(await page.locator('#inline-center-dossier-reply textarea:visible').inputValue(), 'The east trail is ready.');
    await capture(false, 'dossier-reply');
    await press('#inline-kind-message');
    await capture(false, 'message');
    if (phone) await press('#things-open');
    await press('#new-message');
    await page.locator('#new-message-sheet[open]').waitFor();
    await capture(true, 'message');
    await press('#inline-kind-dossier-reply');
    await capture(true, 'dossier-reply');
    await page.close();
  }
  console.log(engine, rows.length, 'states', failures.length, 'violations');
  assert.deepEqual(failures, []);
} finally {
  await writeFile(join(output, 'measurements.json'), JSON.stringify({ engine, rows, failures }, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}

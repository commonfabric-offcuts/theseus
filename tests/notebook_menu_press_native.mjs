import assert from 'node:assert/strict';
import { sheet, sheetPage, pageAction } from './notebook_view_native.mjs';

// Opening a page records memory.read. Place the resulting shelf paint inside
// the native press instead of hoping the network happens to land it there.
// The server response, shelf rendering, focus, hit testing and click are real.
async function holdReadPaint(id) {
  const app = [...document.scripts].find(script => script.src.includes('/app.mjs'));
  const { KnowledgeShelf } = await import(new URL('./knowledge-shelf.mjs', app.src));
  const paint = KnowledgeShelf.prototype.paint;
  const trace = window.menuPress = { events: [], openings: 0 };
  const menus = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.classList?.contains('notebook-palette')) trace.openings++;
    }
  });
  menus.observe(document.body, { childList: true, subtree: true });
  const preview = document.querySelector('#topic-knowledge .topic-pin-panel:not([hidden]) .topic-pin-preview');
  function sample(stage, event) {
    const menu = document.querySelector('#notebook-sheet-dialog button.notebook-menu');
    const box = menu.getBoundingClientRect();
    trace.events.push({ stage, y: scrollY, height: document.documentElement.scrollHeight,
      preview: preview.getBoundingClientRect().height, menu: [box.x, box.y, box.width, box.height],
      active: document.activeElement.className, editing: document.activeElement.matches('.notebook-text'),
      target: event.target.localName, onMenu: menu.contains(event.target),
      trusted: event.isTrusted, pointer: event.pointerType });
  }
  const listeners = new AbortController();
  window.finishPress = () => { listeners.abort(); menus.disconnect(); return trace; };
  let release;
  KnowledgeShelf.prototype.paint = function () {
    const page = this.pages.find(item => item.id === id);
    if (!page || page.read_revision !== page.revision) return paint.call(this);
    trace.ready = true;
    release = () => {
      KnowledgeShelf.prototype.paint = paint;
      paint.call(this);
    };
  };
  for (const type of ['pointerdown', 'pointerup', 'click']) {
    addEventListener(type, event => {
      if (!release) return;
      sample(type, event);
      if (type === 'pointerdown') {
        window.paintDuringPress = () => {
          release();
          // Do not force layout between the refresh and WebKit targeting
          // pointerup. Checking membership needs no style or box reads.
          trace.retained = preview.isConnected;
        };
        // A touchscreen tap delivers both ends in a single driver command.
        if (event.pointerType === 'touch') window.paintDuringPress();
      }
    }, { capture: true, signal: listeners.signal });
  }
}

export async function notebookMenuPressChecks({
  check, page, until, control, view, facts, shot, observations, listed, card, prepareTile, cardsBody, tap,
}) {
  const more = sheet + ' button.notebook-menu', text = sheetPage + ' .notebook-text';
  for (const width of [375, 390, 1280]) for (const look of ['black', 'paper']) {
    for (const input of width === 1280 ? ['mouse'] : ['mouse', 'touch']) {
      const label = `menu-2086-${width}-${look}-${input}`;
      await check('notebook item 2086 ' + label + ' opens once as the page is marked read', async () => {
        const { topic_id } = await control({ method: 'own_topic', operation_id: label, title: 'Notebook menu' });
        // Scroll the expanded preview to the foot of a real Knowledge shelf.
        const { item_ids } = await control({ method: 'seed', topic_id, memory_items: 8 });
        const id = item_ids.at(-1), title = 'Writing plans';
        const change = await control({ method: 'memory_revise', item_id: id, operation_id: id + '-plans',
          expected_revision: 1, title, body: cardsBody });
        assert.equal(change.status, 'committed');
        const p = await page(label, null, true, { url: facts.origin + '/?topic=' + topic_id, beforeNavigate: async q => {
          await q.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 760 });
          if (input === 'touch') await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
          await q.pw.addInitScript(value => {
            window.priorLook = localStorage.getItem('theseus-look');
            localStorage.setItem('theseus-look', value);
          }, look);
        } });
        const menuReady = () => p.evaluate("Boolean(document.activeElement.closest('.notebook-palette'))");
        const current = () => view('memory_current', { item_id: id });
        try {
          assert.deepEqual(await p.evaluate("[innerWidth, document.documentElement.dataset.look, matchMedia('(pointer:coarse)').matches]"),
            [width, look, input === 'touch']);
          await listed(p, card(id), 'the Notebook tile is visible');
          const open = await prepareTile(p, card(id));
          await p.pw.evaluate(holdReadPaint, id);
          await open();
          await until(() => p.evaluate(`menuPress.ready && document.activeElement.matches('${text}')`), 'read refresh pending with Text focused');
          await shot(p, label + '-editing');
          if (input === 'touch') await tap(p, more);
          else {
            const { x, y } = await p.box(more);
            await p.pw.mouse.move(x + 12, y + 12);
            await p.pw.mouse.down();
            try { await p.evaluate('paintDuringPress()'); }
            finally { await p.pw.mouse.up(); }
          }
          const { events, openings, retained } = await p.evaluate('finishPress()');
          observations.push({ name: label, events, openings, retained });
          assert.equal(openings, 1, JSON.stringify(events));
          assert.deepEqual(events.map(e => e.stage), ['pointerdown', 'pointerup', 'click']);
          const [down, up, click] = events;
          assert.ok(down.editing, 'Text still has focus when the press starts');
          if (input === 'mouse') assert.ok(!up.editing, 'Text lost focus during the mouse press');
          assert.ok(down.trusted && down.onMenu && up.trusted && up.onMenu && click.trusted && click.onMenu, JSON.stringify(events));
          assert.deepEqual([down.pointer, up.pointer], [input, input]);
          assert.ok(down.preview > 0 && (width === 1280 || down.y > 0));
          assert.equal(retained, true, 'marking the page read preserved the expanded preview');
          assert.deepEqual([up.height, up.y, up.preview, up.menu], [down.height, down.y, down.preview, down.menu]);
          await until(menuReady, 'the open Menu has focus');
          await shot(p, label + '-menu');
          await p.key('Escape');
          await until(() => p.evaluate(`document.activeElement.matches('${more}') && !document.querySelector('.notebook-palette')`), 'Escape returns focus to Menu');
          await p.key('Enter');
          await until(menuReady, 'Enter reopens Menu');
          await p.point(pageAction('draft'));
          await until(async () => (await current()).draft, 'Private draft is saved');
          await p.point(text);
          await p.send('Input.insertText', { text: 'Keep these words.' });
          if (input === 'touch') await tap(p, more);
          else await p.point(more);
          await until(menuReady, 'Menu opens while saving the edit');
          await p.key('Escape');
          await until(async () => (await current()).body.includes('Keep these words.'), 'the draft edit reaches Core');
          const saved = await current();
          assert.equal(saved.draft, true);
          assert.equal(saved.body.replace('Keep these words.', ''), cardsBody);
          assert.deepEqual(p.errors, []);
        } finally {
          await p.pw.evaluate(() => window.priorLook === null ? localStorage.removeItem('theseus-look') :
            localStorage.setItem('theseus-look', window.priorLook));
          await p.close();
        }
      });
    }
  }
}

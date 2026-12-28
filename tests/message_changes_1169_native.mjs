import assert from 'node:assert/strict';

// One separately selected reading case. This owns no browser/fixture lifecycle;
// the reading harness retains its isolated context and verified teardown.
export async function messageChanges1169({ check, until, control, shot }, helpers) {
  const { seed, open, centre, press, lit, light, readerOn, closeReader, card, words } = helpers;
  await check('reading 1169 added words and hide show changes across dossier card and Reader', async () => {
    const topic = 'changes-1169-native', old = 'The rate is 0.4%, ready today.', latest = 'The rate is 0.3%, ready today.';
    const ids = await seed(topic, [
      ['root', { sender: 'aim-core', join: true, body: old, read: true }],
      ['reply', { sender: 'person', reply_to: 'root', body: 'Keeping this numeric correction together.' }],
    ]);
    const edit = await control({ method: 'agent_edit', operation_id: topic + '-edit', sender: 'aim-core', message_id: ids.root, body: latest });
    assert.deepEqual([edit.status, edit.result?.message_id, edit.result?.revision], ['committed', ids.root, 2]);
    const p = await open(topic, 'phone', topic, ids.root, 'window.holdReads = true');
    try {
      const root = card(ids.root), preview = words(ids.root), byline = root + ' > .message-author';
      const dossier = `#messages .reply-stack[data-stack="${ids.root}"][data-dossier="${ids.root}"]`;
      const toggle = byline + ' .message-changes-toggle[role="button"]';
      const shown = selector => p.evaluate(`(e => Boolean(e &&
        e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
        [...e.getClientRects()].some(r => r.width > 0 && r.height > 0)
      ))(document.querySelector(${JSON.stringify(selector)}))`);
      const expectToggle = (selector, accepted) => until(() => shown(selector +
        `[aria-pressed="${accepted}"][aria-label="${accepted ? 'Show changes' : 'Accept changes'}"]`), '1169 visible toggle for this revision');
      const expose = async accepted => {
        // The tab also has an author when open. Pressing it then closes the dossier.
        const current = () => p.evaluate(`document.body?.dataset.ready === 'true' &&
          document.querySelector(${JSON.stringify(root)})?.closest(${JSON.stringify(dossier)})?.dataset.fold`);
        let level = await until(current, '1169 exact dossier level');
        for (const closed of ['head', 'folded']) {
          if (level !== closed || await shown(byline)) continue;
          const expand = dossier + `[data-fold="${level}"] > .stack-toggle[aria-expanded="false"]`;
          await until(() => shown(expand), '1169 closed dossier offers disclosure');
          await centre(p, expand);
          await press(p, 'phone', expand);
          level = await until(async () => {
            const next = await current();
            return (next === 'open' || (closed === 'head' && next === 'folded')) && next;
          }, '1169 disclosure advanced the edited dossier');
        }
        for (const row of ['.message-earlier', '.message-folded']) {
          const line = root + ' > ' + row + ' > .folded-words';
          if (!await shown(byline) && await shown(line)) {
            await centre(p, line);
            await press(p, 'phone', line);
          }
        }
        await until(async () => await shown(byline) && await shown(preview), '1169 dossier byline and body are visible');
        await expectToggle(toggle, accepted);
        await centre(p, toggle);
      };
      const marks = selector => p.evaluate(`(h=>({added:[...h.querySelectorAll('ins.added-words')].map(n=>{const c=n.cloneNode(true);c.querySelectorAll('.sr-only').forEach(s=>s.remove());return c.textContent}),removed:[...h.querySelectorAll('del.struck-words')].map(n=>{const c=n.cloneNode(true);c.querySelectorAll('.sr-only').forEach(s=>s.remove());return c.textContent})}))(document.querySelector(${JSON.stringify(selector)}))`);
      await expose(false);
      assert.deepEqual(await marks(preview), { added: ['0.3%'], removed: ['0.4%'] });
      assert.ok(await p.evaluate(`document.querySelector(${JSON.stringify(root)}).closest('.reply-stack') !== null`), 'actual dossier card');
      for (const scheme of ['light', 'dark']) {
        await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
        assert.equal(await p.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(preview + ' ins')})).textDecorationLine.includes('underline')`), true);
        await shot(p, '1169-dossier-' + scheme);
      }
      await press(p, 'phone', toggle);
      await expectToggle(toggle, true);
      assert.deepEqual(await marks(preview), { added: [], removed: [] });
      assert.equal(await p.evaluate(`document.querySelector('#reader').open`), false, 'switch did not activate enclosing card');
      if (!(await lit(p)).includes(ids.root)) await light(p, 'phone', ids.root);
      const more = '.message-bar:not([hidden]) [data-act="more"]';
      await until(async () => (await lit(p)).includes(ids.root) && await shown(more), 'edited root owns More');
      await press(p, 'phone', more);
      const read = '.message-menu-list button[data-menu-key="open-reader"][data-menu-label="Open in Reader"]:enabled:not([aria-disabled=true])';
      await until(() => shown(read), 'edited root offers Open in Reader');
      const first = p.calls.length;
      await press(p, 'phone', read);
      await until(() => p.calls.slice(first).some(({ payload }) => payload?.name === 'source' &&
        payload.args?.kind === 'message' && payload.args.id === ids.root), 'Reader requested the edited root');
      await until(async () => (await readerOn(p))?.startsWith(latest), 'Reader shows the corrected rate');
      await expectToggle('#reader-origin .message-changes-toggle', true);
      assert.deepEqual(await marks('#source-body'), { added: [], removed: [] });
      await press(p, 'phone', '#reader-origin .message-changes-toggle');
      assert.deepEqual(await marks('#source-body'), { added: ['0.3%'], removed: ['0.4%'] });
      // Focus then a real keyboard Return; no handler invocation substitutes for it.
      await p.evaluate(`document.querySelector('#reader-origin .message-changes-toggle').focus()`);
      await p.key('Enter');
      assert.deepEqual(await marks('#source-body'), { added: [], removed: [] });
      assert.equal(await p.evaluate(`document.activeElement === document.querySelector('#reader-origin .message-changes-toggle')`), true);
      await expectToggle('#reader-origin .message-changes-toggle', true);
      await closeReader(p, 'phone');
      // Page.reload can return while the old page still shows the accepted edit.
      // Cache the first reading per window since WebKit's timeOrigin can drift.
      const origin = await p.evaluate('(window.documentOrigin ??= performance.timeOrigin)');
      await p.send('Page.reload');
      await until(async () => {
        try {
          return await p.evaluate(`(window.documentOrigin ??= performance.timeOrigin) !== ${origin} &&
            document.body?.dataset.ready === 'true'`);
        } catch (error) {
          if (/Inspected target navigated or closed|Execution context was destroyed|Cannot find context/.test(error.message)) return false;
          throw error;
        }
      }, '1169 new document after reload');
      await expose(true);
      assert.deepEqual(await marks(preview), { added: [], removed: [] }, 'device-local hide survives reload');
      const next = await control({ method: 'agent_edit', operation_id: topic + '-edit-3', sender: 'aim-core', message_id: ids.root, revision: 2, body: 'The rate is 0.2%, ready today.' });
      assert.deepEqual([next.status, next.result?.message_id, next.result?.revision], ['committed', ids.root, 3]);
      await until(async () => (await marks(preview)).added.includes('0.2%'), 'next revision defaults to shown');
      await expectToggle(toggle, false);
      assert.equal(await p.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

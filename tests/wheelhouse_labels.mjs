import assert from 'node:assert/strict';

// Sample the whole card in one frame so a live repaint cannot mix revisions.
export async function checkWheelhouseLabels(card) {
  const snapshot = await card.evaluate(el => {
    const chip = el.querySelector('.wh-heartbeat');
    const target = el.querySelector('a.wh-word');
    return {
      titles: el.hasAttribute('title') || el.querySelectorAll('[title], title').length,
      update: el.querySelector('.wh-update').getAttribute('aria-label'),
      pending: Boolean(el.querySelector('.wh-update .item-waiting')),
      schedule: chip.getAttribute('aria-label'),
      saving: chip.getAttribute('aria-busy') === 'true',
      cadence: chip.querySelector('.wh-heartbeat-label').textContent,
      target: target && [target.textContent, target.getAttribute('aria-label')],
      tiles: [...el.querySelectorAll('a.wh-tile')].map(tile =>
        [tile.querySelector('.wh-tile-name').textContent, tile.getAttribute('aria-label')]),
    };
  });
  assert.equal(snapshot.titles, 0);
  assert.equal(snapshot.update, snapshot.pending ? 'Waiting for a Wheelhouse update' : 'Update now');
  assert.equal(snapshot.schedule, snapshot.saving ? 'Saving Wheelhouse schedule…' : 'Wheelhouse updates · ' + snapshot.cadence);
  if (snapshot.target) assert.equal(snapshot.target[1], snapshot.target[0] + ' · Open Isolated wiring');
  for (const [title, summary] of snapshot.tiles) assert.ok(summary?.startsWith(title + ' · '), summary);
}

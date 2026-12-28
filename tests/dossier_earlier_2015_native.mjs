// Exercise the non-paged production renderer separately from the topic's
// reply runs. No topic nodes, response bodies or application flags change.
// Use a real document for row layout, keyboard activation and focus.
import assert from 'node:assert/strict';

async function mountBoundary() {
  const script = [...document.scripts].find(el => el.src.includes('/app.mjs'));
  const { arrangeStacks, stackState, setLevel } = await import(new URL('reply-stacks.mjs', script.src).href);
  const list = document.createElement('div');
  list.id = 'earlier-boundary';
  list.style.cssText = 'position:fixed;inset:0;overflow:auto;z-index:9999;background:var(--paper)';
  document.body.append(list);
  const messages = new Map();
  const state = stackState(list);
  const draw = () => arrangeStacks(list, messages, { viewer: 'reader', unread: () => true });
  const append = count => {
    while (messages.size < count) {
      const seq = messages.size + 1, id = 'boundary-' + seq;
      const item = { id, seq, topic_id: 'boundary', author_id: 'other', body: 'Reply ' + seq,
        reply_to: seq === 1 ? null : 'boundary-1', acts: { folded: false, starred: false } };
      const node = document.createElement('div');
      node.className = 'message-card';
      node.tabIndex = 0;
      Object.assign(node.dataset, { id, seq: String(seq) });
      for (const [role, text] of [['author', 'other'], ['preview', item.body]]) {
        const span = document.createElement('span');
        span.className = 'message-' + role;
        span.textContent = text;
        node.append(span);
      }
      list.append(node);
      messages.set(id, item);
    }
    draw();
  };
  const reset = () => {
    for (const level of ['folded', 'open']) { setLevel(state, state.stacks[0], level); draw(); }
  };
  const look = () => {
    const folder = list.querySelector('.reply-stack');
    const row = folder.querySelector('.stack-earlier');
    const cards = [...folder.querySelectorAll('.message-card')].filter(node => node.getClientRects().length);
    return { count: row?.textContent ?? null, head: folder.dataset.headOpen,
      shown: cards.map(node => node.dataset.id + (node.dataset.earlier === 'true' ? ':row' : '')) };
  };
  window.earlierBoundary = { append, reset, look };
}

export async function earlierBoundary(p, device, shot, theme) {
  await p.evaluate(`(${mountBoundary.toString()})()`);
  try {
    const look = action => p.evaluate(`(()=>{const {append,reset,look}=window.earlierBoundary;${action};return look()})()`);
    const ids = (first, last) => Array.from({ length: last - first + 1 }, (_, n) => 'boundary-' + (first + n));
    const whole = n => ({ count: null, head: 'true', shown: ids(1, n) });
    for (const n of [2, 5, 7]) assert.deepEqual(await look(`append(${n})`), whole(n), 'seven or fewer have no earlier row');
    const top = n => p.evaluate(`(()=>{const node=document.querySelector('#earlier-boundary [data-id="boundary-${n}"]');
      if (!node?.getClientRects().length) throw new Error('missing reading position for ${n}');
      return Math.round(node.getBoundingClientRect().top)})()`);
    const opening = await top(1);
    assert.deepEqual(await look('append(8)'), whole(8), 'arrival leaves the seven and their opening in place');
    assert.equal(await top(1), opening, 'the opening stays at its original position when the eighth arrives');
    assert.deepEqual(await look('reset()'), { count: '1 earlier message · 1 new', head: 'false', shown: ids(1, 8) });
    assert.deepEqual(await look('append(9);reset()'), { count: '2 earlier messages · 2 new', head: 'false', shown: [ ...ids(1, 1), ...ids(3, 9)] });
    const button = '#earlier-boundary .stack-earlier';
    for (const width of !shot ? [] : device === 'phone' ? [390, 375, 320] : [1280]) {
      if (device === 'phone') await p.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
      const paint = await p.evaluate(`(()=>{const b=document.querySelector('${button}'),f=b.querySelector('.stack-fresh');
        const w=b.querySelector('.stack-earlier-words').getBoundingClientRect(),n=f.getBoundingClientRect(),r=b.getBoundingClientRect();
        const t=document.createElement('span');t.style.color='var(--highlight-text)';b.append(t);const want=getComputedStyle(t).color;t.remove();
        return {highlighted:getComputedStyle(f).color===want&&want!==getComputedStyle(b).color,oneLine:Math.abs(w.top-n.top)<3,height:r.height>=44,
          sideways:r.right>innerWidth||r.left<0||b.scrollWidth>b.clientWidth+1||document.documentElement.scrollWidth>innerWidth}})()`);
      assert.deepEqual(paint, { highlighted:true, oneLine:true, height:true, sideways:false }, `${device} ${width}px: earlier count and new count fit`);
    }
    if (shot) for (const scheme of ['light', 'dark']) { await theme(p, scheme); await shot(p, `stack-earlier-fresh-${device}-${scheme}`); }
    await p.evaluate(`document.querySelector('${button}').focus()`);
    await p.key('Enter');
    assert.equal(await p.evaluate('document.activeElement?.dataset.id'), 'boundary-1', 'Return focuses the first earlier message');
    const rows = ['boundary-1', 'boundary-2:row', ...ids(3, 9)];
    assert.deepEqual(await look(''), { count: null, head: 'true', shown: rows }, 'earlier rows appear in order before the seven');
    const row = await top(2), firstCard = await top(3);
    assert.deepEqual(await look('append(10)'), { count: null, head: 'true', shown: [...rows, 'boundary-10'] }, 'a new arrival hides no row');
    assert.equal(await top(2), row, 'the earlier row being read holds its position');
    assert.equal(await top(3), firstCard, 'the oldest visible card holds its position');
    assert.deepEqual(await look('reset()'), { count: '3 earlier messages · 3 new', head: 'false', shown: ['boundary-1', ...ids(4, 10)] });
  } finally {
    await p.evaluate("document.querySelector('#earlier-boundary')?.remove();delete window.earlierBoundary");
  }
}

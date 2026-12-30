// Check the rendered isolated reply, using the browser's actual rem size.
// On touch the visual viewport can move separately from the layout viewport.
import assert from 'node:assert/strict';

export async function checkIsolatedStyle(target, result, { phone, reduced }) {
  const style = result.style = await target.evaluate(async card => {
    const dim = card.closest('.reply-stack').querySelector(':scope > .chat-reply-dim');
    await Promise.all(dim.getAnimations().map(animation => animation.finished));
    const composer = card.querySelector(':scope > .card-reply-composer');
    const field = composer.querySelector('.field-box > textarea[id$="-writing-body"]');
    const send = composer.querySelector('.compose-actions > .compose-send');
    const surface = card.querySelector(':scope > .chat-surface');
    const layer = getComputedStyle(dim), input = getComputedStyle(field), hint = getComputedStyle(composer, '::after');
    const backdrop = css => css.backdropFilter || css.webkitBackdropFilter || 'none';
    const filtered = [];
    for (const start of [surface, composer, field]) {
      for (let element = start; element; element = element.parentElement) {
        const css = getComputedStyle(element);
        if (css.filter !== 'none' || backdrop(css).includes('blur(')) filtered.push(element.className);
      }
    }
    const hit = node => {
      const { left, top, width, height } = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    };
    return {
      fine: matchMedia('(hover:hover) and (pointer:fine)').matches,
      reduced: matchMedia('(prefers-reduced-motion:reduce)').matches,
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
      backdrop: backdrop(layer), dim: layer.backgroundColor, opacity: layer.opacity,
      duration: layer.animationDuration, animation: layer.animationName,
      above: Number(getComputedStyle(card).zIndex) > Number(layer.zIndex), filtered,
      input: [input.borderRadius, input.minHeight, input.paddingTop, input.paddingRight, input.paddingBottom, input.paddingLeft],
      sendRadius: getComputedStyle(send).borderRadius, sendHeight: send.getBoundingClientRect().height,
      hits: [hit(field), hit(send)], hint: hint.content, hintSize: hint.fontSize,
    };
  });
  const rem = (value, expected) => assert.ok(Math.abs(parseFloat(value) - style.rem * expected) < .05,
    `${value} should be ${expected}rem`);
  assert.equal(style.fine, !phone);
  assert.equal(style.reduced, reduced);
  assert.equal(style.above, true);
  assert.deepEqual(style.filtered, [], 'the focused card and controls stay sharp');
  assert.deepEqual(style.hits, [true, true]);
  assert.equal(style.opacity, '1');
  if (phone) {
    assert.equal(style.backdrop, 'none');
    assert.match(style.dim, /^rgba\(0, 0, 0, 0\.38\)$/);
    assert.equal(style.hint, 'none');
  } else {
    assert.match(style.backdrop, /^blur\(7px\) brightness\((0\.55|55%)\)$/);
    assert.equal(style.dim, 'rgba(0, 0, 0, 0)');
    assert.equal(style.hint, '"Esc or a press outside returns to the dossier"');
    rem(style.hintSize, .75);
  }
  if (phone || reduced) assert.equal(style.animation, 'none');
  else {
    assert.equal(style.animation, 'chat-reply-fade');
    assert.equal(style.duration, '0.18s');
  }
  [1.2, 2.4, .55, .9, .55, .9].forEach((value, i) => rem(style.input[i], value));
  rem(style.sendRadius, 1.2);
}

export async function checkReplyFocus(target) {
  assert.equal(await target.evaluate(el => el === document.activeElement ||
    document.activeElement?.outerHTML.slice(0, 120)), true, 'focus returns to the source bubble');
}

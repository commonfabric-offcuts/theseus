// Offsets are CSS pixels. A missing anchor is a result, never a zero.
export function summarize(run) {
  const { frames, target, firstMs, cancelMs, heading, returning, follow } = run;
  const last = frames.at(-1);
  // Travel ends on the first successful landing. Do not restart the
  // observation window when a later frame happens to recover the offset.
  const travel = returning || run.trigger === 'close';
  const landing = travel ? frames.findIndex(f => target != null && f.top != null &&
    Math.abs(f.top - target) <= 1) : heading ? frames.findIndex(f => firstMs != null && f.ms >= firstMs) : 0;
  const reading = landing < 0 ? [] : frames.slice(landing).filter(f => cancelMs == null || f.ms < cancelMs);
  const peak = key => {
    const offsets = reading.flatMap(f => f[key] == null || target == null ? [] : [Math.abs(f[key] - target)]);
    return offsets.length ? Math.max(...offsets) : null;
  };
  const final = target == null || last?.top == null ? null : Math.abs(last.top - target);
  const missing = reading.filter(f => f.top == null).length;
  const max = peak('top');
  const heights = reading.map(f => f.height);
  return {
    samples: reading.length, missing, rawPeak: peak('raw'), peak: max, final,
    landedMs: reading[0]?.ms ?? null, intent: run.intent ? checkIntent(run) : null,
    heightRange: heights.length ? Math.max(...heights) - Math.min(...heights) : null,
    withinPixel: follow || cancelMs != null ? null : max != null && max <= 1 && !missing,
  };
}

function checkIntent({ intent, frames, startY, cancelMs }) {
  // This fixture scrolls downward. Reject a snap-back before we save the
  // new reference, then check text (document Y can change on an arrival).
  const before = frames.slice(0, intent.index);
  const moved = cancelMs != null && intent.y > startY + 10 && before.every(f => f.y <= intent.y + 1);
  const after = frames.slice(intent.index);
  const errors = after.flatMap(f => f.intentTop == null ? [] : [Math.abs(f.intentTop - intent.top)]);
  const peak = errors.length ? Math.max(...errors) : null;
  const missing = after.length - errors.length;
  return { moved, missing, peak, kept: moved && !missing && peak != null && peak <= 1 };
}

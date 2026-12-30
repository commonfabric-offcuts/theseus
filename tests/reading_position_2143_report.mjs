// Offsets are CSS pixels. A missing anchor is a result, never a zero.
export function summarize(run) {
  const { frames, target, firstMs, cancelMs, heading, returning, follow } = run;
  const last = frames.at(-1);
  const reading = frames.filter(f => (!heading || (firstMs != null && f.ms >= firstMs)) &&
    (cancelMs == null || f.ms < cancelMs));
  const peak = key => {
    const offsets = reading.flatMap(f => f[key] == null || target == null ? [] : [Math.abs(f[key] - target)]);
    return offsets.length ? Math.max(...offsets) : null;
  };
  const final = target == null || last?.top == null ? null : Math.abs(last.top - target);
  const missing = reading.filter(f => f.top == null).length;
  const max = peak('top');
  // Back, reload and closing the editor have intentional travel of their own.
  // Report their whole paths, judging return separately from stationary drift.
  const travel = returning || run.trigger === 'close';
  const offset = travel ? final : max;
  const heights = reading.map(f => f.height);
  return {
    samples: reading.length, missing, rawPeak: peak('raw'), peak: max, final,
    heightRange: heights.length ? Math.max(...heights) - Math.min(...heights) : null,
    withinPixel: follow || cancelMs != null ? null :
      offset != null && offset <= 1 && (travel || !missing),
  };
}

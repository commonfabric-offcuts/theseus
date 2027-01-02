const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
const tones = ['sa', 'th', 't', 'r', 'b', 'y'];

export function initials(name) {
  const parts = name.trim().split(/\s+/);
  const first = word => graphemes.segment(word).containing(0)?.segment ?? '';
  const start = first(parts[0]);
  const pair = start + first(parts.length > 1 ? parts.at(-1) : parts[0].slice(start.length));
  return pair.toUpperCase() || '?';
}

// Keep the same face on a rename and when the participant list changes.
export function faceTone(id) {
  let value = 2166136261;
  for (const char of id) value = Math.imul(value ^ char.codePointAt(0), 16777619);
  return tones[(value >>> 0) % tones.length];
}

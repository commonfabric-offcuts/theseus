const CROPS = ['whole', 'photo', 'headline'];

const PALETTES = [
  { colors: { ground: '#f5f0e4', ink: '#282225', accent: '#8b2e3f' }, warm: true },
  { colors: { ground: '#e66c44', ink: '#2b1513', accent: '#64261d' }, red: true, warm: true },
  { colors: { ground: '#161315', ink: '#f5efe7', accent: '#ff8e8c' }, red: true },
  { colors: { ground: '#d7ad75', ink: '#34241c', accent: '#862920' }, warm: true },
  { colors: { ground: '#edf1f0', ink: '#182626', accent: '#225e54' } },
  { colors: { ground: '#192432', ink: '#f5f0e4', accent: '#cce08b' } },
];

export const DESIGN_STEERS = [
  { id: 'angrier', label: 'Angrier', families: ['poster', 'riso', 'broadsheet'], palette: 'red', loudness: 2 },
  { id: 'quieter', label: 'Quieter', families: ['editorial', 'night', 'telegram'], loudness: 0 },
  { id: 'newspaper', label: 'Like a newspaper', families: ['broadsheet', 'clipping', 'telegram'] },
  { id: 'warmer', label: 'Warmer', palette: 'warm' },
  { id: 'simpler', label: 'Simpler', families: ['swiss', 'editorial'], loudness: 0 },
];

export const DESIGN_FAMILY_WORDS = {
  broadsheet: { name: 'Broadsheet', why: 'The headline and columns give the post the feel of a front page.' },
  poster: { name: 'Poster', why: 'The large title word gives the post a strong lead.' },
  clipping: { name: 'Clipping', why: 'The taped photo and handwritten note feel like a saved clipping.' },
  editorial: { name: 'Editorial', why: 'The italic headline and spacious copy make room for a slower read.' },
  swiss: { name: 'Swiss', why: 'The grid gives the words and image a clear reading order.' },
  night: { name: 'Night', why: 'The dark ground and low-set words draw attention to the image.' },
  riso: { name: 'Riso', why: 'The overlapping inks give the title and photo a printed texture.' },
  telegram: { name: 'Telegram', why: 'The ruled paper gives the words the directness of a dispatch.' },
};

const pick = (choices, random) => choices[Math.floor(random() * choices.length)];

function weightedFamily(remaining, weight, random) {
  let draw = random() * remaining.reduce((total, entry) => total + weight(entry.family), 0);
  return remaining.find(entry => (draw -= weight(entry.family)) < 0) ?? remaining.at(-1);
}

export function rollCardDesigns(families, { body, image, steer, loudness, lockedFamily, lockedPalette }, random = Math.random) {
  const directive = DESIGN_STEERS.find(option => option.id === steer);
  const available = families.filter(entry => entry.faces.length);
  const locked = available.find(entry => entry.family === lockedFamily);
  const remaining = [...available];
  const news = /(?:https?:\/\/|\b(?:news|headline|report|article)\b)/i.test(body);
  const weight = family => 1
    + (directive?.families?.includes(family) ? 9 : 0)
    + (news && ['broadsheet', 'poster'].includes(family) ? 5 : 0)
    + (image && ['clipping', 'night', 'editorial'].includes(family) ? 2 : 0);
  const palettes = directive?.palette ? PALETTES.filter(palette => palette[directive.palette]) : PALETTES;
  const designs = [];
  const count = locked ? 6 : Math.min(6, remaining.length);
  for (let index = 0; index < count; index++) {
    const entry = locked ?? weightedFamily(remaining, weight, random);
    if (!locked) remaining.splice(remaining.indexOf(entry), 1);
    designs.push({
      family: entry.family,
      palette: { ...(lockedPalette ?? pick(palettes, random).colors) },
      face: pick(entry.faces, random),
      crop: pick(image ? CROPS : ['whole', 'headline'], random),
      loudness,
      seed: Math.floor(random() * 0x80000000),
    });
  }
  return designs;
}

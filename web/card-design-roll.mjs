// Only offer crops each shared layout renders differently.
const CROPS = {
  broadsheet: ['whole', 'photo', 'headline'],
  poster: ['whole', 'photo', 'headline'],
  clipping: ['whole', 'photo', 'headline'],
  swiss: ['whole', 'photo', 'headline'],
  editorial: ['whole', 'photo'],
  night: ['whole', 'photo'],
  riso: ['whole', 'photo'],
  telegram: ['whole', 'photo'],
};

export function cardDesignCrops(family, photo) {
  return (photo && CROPS[family]) || ['whole'];
}

export function photoCanCrop({ content_type, width, height } = {}) {
  return /^image\/(?:jpeg|hei[cf])$/i.test(content_type ?? '') &&
    width > 0 && height > 0 && width >= height / 2 && width <= height * 2;
}

const PALETTES = [
  { colors: { ground: '#f5f0e4', ink: '#282225', accent: '#8b2e3f' }, warm: true, quiet: true },
  { colors: { ground: '#e66c44', ink: '#2b1513', accent: '#64261d' }, red: true, warm: true, loud: true },
  { colors: { ground: '#161315', ink: '#f5efe7', accent: '#ff8e8c' }, red: true, loud: true },
  { colors: { ground: '#d7ad75', ink: '#34241c', accent: '#862920' }, warm: true },
  { colors: { ground: '#edf1f0', ink: '#182626', accent: '#225e54' }, quiet: true },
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

function takeWeighted(remaining, weight, random) {
  let draw = random() * remaining.reduce((total, entry) => total + weight(entry), 0);
  const index = remaining.findIndex(entry => (draw -= weight(entry)) < 0);
  return remaining.splice(index, 1)[0];
}

export const isNewsDraft = body => /(?:https?:\/\/|\b(?:news|headline|report|article)\b)/i.test(body);

export function rollCardDesigns(families, { body, image, cropPhoto = image, steer, loudness, lockedFamily, lockedPalette }, random = Math.random) {
  const directive = DESIGN_STEERS.find(option => option.id === steer);
  const available = families.filter(entry => entry.faces.length);
  const locked = available.find(entry => entry.family === lockedFamily);
  const remaining = [...available];
  const news = isNewsDraft(body);
  const dialSteer = loudness === 0 ? DESIGN_STEERS[1] : loudness === 2 ? DESIGN_STEERS[0] : null;
  const weight = ({ family }) => 1
    + (directive?.families?.includes(family) ? 9 : 0)
    + (dialSteer?.families?.includes(family) ? 3 : 0)
    + (news && ['broadsheet', 'poster'].includes(family) ? 5 : 0)
    + (image && ['clipping', 'night', 'editorial'].includes(family) ? 2 : 0);
  const paletteFilter = directive?.palette ?? (loudness === 0 ? 'quiet' : loudness === 2 ? 'loud' : null);
  const palettes = paletteFilter ? PALETTES.filter(palette => palette[paletteFilter]) : PALETTES;
  const colors = lockedPalette ? [lockedPalette] : palettes.map(entry => entry.colors);
  const cropsFor = family => cardDesignCrops(family, cropPhoto);
  const favoredCrop = loudness === 0 ? 'whole' : loudness === 2 ? 'headline' : null;
  const record = (family, face, palette, crop) => ({
    family, palette: { ...palette }, face, crop, loudness, seed: Math.floor(random() * 0x80000000),
  });
  if (locked) {
    const crops = cropsFor(locked.family);
    const variants = locked.faces.flatMap(face => colors.flatMap(palette => crops.map(crop => ({ face, palette, crop }))));
    return Array.from({ length: Math.min(6, variants.length) }, () => {
      const variant = takeWeighted(variants, ({ crop }) => crop === favoredCrop ? 2 : 1, random);
      return record(locked.family, variant.face, variant.palette, variant.crop);
    });
  }
  return Array.from({ length: Math.min(6, remaining.length) }, () => {
    const { family, faces } = takeWeighted(remaining, weight, random);
    const crops = cropsFor(family);
    const cropChoices = crops.includes(favoredCrop) ? [...crops, favoredCrop] : crops;
    return record(family, pick(faces, random), pick(colors, random), pick(cropChoices, random));
  });
}

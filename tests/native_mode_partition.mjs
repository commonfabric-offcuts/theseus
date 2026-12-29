// Every producer enumerates the whole mode. Cuts mark the first case of
// independent fixture groups, so only the selected actions run.
const boundaries = {
  '--rail': 'rail item 944 laptop light:',
  '--notebook': 'notebook item 644 390 light normal page:',
  '--reading': 'reading dossier look overlaps visible cards by 12px',
};

export function nativeModePartition(mode, part, filter) {
  if (part === undefined) return null;
  const legacy = part === '1' || part === '2';
  const selection = legacy ? { index: Number(part), cuts: [boundaries[mode]] } : JSON.parse(part);
  const { index, cuts } = selection ?? {};
  if (filter || !Array.isArray(cuts) || !cuts.length || !Number.isInteger(index)
      || index < 1 || index > cuts.length + 1 || new Set(cuts).size !== cuts.length
      || cuts.some(cut => typeof cut !== 'string' || !cut.startsWith(mode.slice(2) + ' '))) {
    throw Error('A split browser mode needs valid boundaries and no case filter.');
  }
  const inventory = [];
  let current = 1, split;
  return {
    accepts(name) {
      for (const [i, cut] of cuts.entries()) {
        if (!name.startsWith(cut)) continue;
        if (current !== i + 1 || !inventory.length || split === inventory.length) {
          throw Error('Empty, repeated or out-of-order browser partition.');
        }
        split = inventory.length;
        current++;
      }
      inventory.push(name);
      return current === index;
    },
    verify() {
      if (current !== cuts.length + 1 || new Set(inventory).size !== inventory.length) {
        throw Error('Missing browser partition or duplicate case.');
      }
    },
    evidence() {
      return legacy ? { index, inventory, split } : { index, inventory, cuts };
    },
  };
}

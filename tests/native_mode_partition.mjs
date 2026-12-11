// Each half enumerates the whole mode. Only actions belonging to that half run.
// Keep the boundary outside groups that share fixture state.
const boundaries = {
  '--rail': 'rail item 944 laptop light:',
  '--notebook': 'notebook item 644 390 light normal page:',
  '--reading': 'reading dossier look overlaps visible cards by 12px',
};

export function nativeModePartition(mode, part, filter) {
  if (part === undefined) return null;
  if (!Object.hasOwn(boundaries, mode) || !['1', '2'].includes(part) || filter) {
    throw Error('A split browser mode needs part 1 or 2, without a case filter.');
  }
  const boundary = boundaries[mode], inventory = [];
  let split = null;
  return {
    accepts(name) {
      if (name.startsWith(boundary)) {
        if (split !== null) throw Error('Browser partition reached its boundary twice.');
        split = inventory.length;
      }
      inventory.push(name);
      return (split === null ? '1' : '2') === part;
    },
    verify() {
      if (!split || split >= inventory.length) throw Error('Browser partition is missing a nonempty half.');
    },
    evidence() {
      return { index: Number(part), inventory, split };
    },
  };
}

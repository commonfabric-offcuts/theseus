import { dossierKind } from '../../web/dossier-kind.mjs';
import { parseBlocks } from '../../web/message-format.mjs';

const sections = ['why', 'what', 'how', 'when', 'who', 'where', 'settled', 'log'];

// Match Core's order for the Slot table. Only lift a whole table out
// of the prose if every cell is accounted for in the two summaries.
export function coverContent(cover) {
  const fields = new Map((cover.sections ?? []).map(({ key, text }) => [key, text]));
  const steps = new Map();
  function extract(source = '') {
    if (!source?.includes('Slot')) return source?.trim();
    const keep = [];
    let from = 0;
    for (const block of parseBlocks(source)) {
      if (block.kind !== 'table' || block.head.cells[0].text !== 'Slot' || block.head.cells.length < 2) continue;
      let lifted = 0;
      for (const { cells } of block.rows) {
        if (cells.length !== block.head.cells.length || !cells[1].text) continue;
        const key = cells[0].text.toLowerCase();
        if ((key === 'now' || key === 'next') && !steps.has(key)) {
          steps.set(key, cells[1].text);
          lifted++;
        }
      }
      if (lifted && lifted === block.rows.length && block.head.cells.length === 2) {
        keep.push(source.slice(from, block.start));
        from = block.end;
      }
    }
    return [...keep, source.slice(from)].join('').trim();
  }
  const how = extract(fields.get('how'));
  const stands = extract(cover.stands);
  for (const [key, value] of fields) fields.set(key, key === 'how' ? how : extract(value));
  const tabs = sections.filter(key => fields.get(key)).map(key => ({
    key, label: key[0].toUpperCase() + key.slice(1), text: fields.get(key),
  }));
  return { kind: dossierKind(cover.birth?.nature) ?? cover.birth?.nature?.trim(),
    done: cover.birth?.done_when?.trim(), stands, now: steps.get('now'), next: steps.get('next'), tabs };
}

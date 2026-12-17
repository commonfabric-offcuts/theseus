import { glyph } from './glyphs.mjs';

const storagePrefix = 'theseus-agent-card-fold:';

function readFold(win, kind) {
  try { return win.localStorage.getItem(storagePrefix + kind) === 'true'; }
  catch { return false; }
}

function paintFold(section, folded) {
  section.toggleAttribute('data-agent-card-folded', folded);
  section.querySelector('.agent-card-disclosure').setAttribute('aria-expanded', String(!folded));
}

export function cardDisclosure(section, kind, label, heading, header = null) {
  const doc = section.ownerDocument;
  const row = doc.createElement('div');
  row.className = 'agent-card-fold-heading';
  const toggle = doc.createElement('button');
  toggle.type = 'button';
  toggle.className = 'things-disclosure ol-disclosure agent-card-disclosure';
  toggle.dataset.agentCardFocus = 'fold:' + kind;
  toggle.setAttribute('aria-label', label + ' section');
  toggle.append(glyph('chevron', doc, 14));
  heading.before(row);
  row.append(toggle, heading);
  (header ?? row).classList.add('agent-card-fold-header');
  const summary = doc.createElement('p');
  summary.className = 'agent-card-empty agent-card-fold-summary';
  section.append(summary);
  section.dataset.agentCardSection = kind;
  paintFold(section, readFold(doc.defaultView, kind));
  toggle.addEventListener('click', () => {
    const folded = !section.hasAttribute('data-agent-card-folded');
    try { doc.defaultView.localStorage.setItem(storagePrefix + kind, String(folded)); }
    catch { /* The disclosure still works without storage. */ }
    for (const card of doc.querySelectorAll('[data-agent-card-section="' + kind + '"]'))
      paintFold(card, folded);
  });
  return summary;
}

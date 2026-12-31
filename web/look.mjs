// The look of the surfaces on this device (designer prototype), in Settings. Each is kept
// in localStorage (with no storage it holds for the page) and set as a data attribute on <html>:
// - Bookends | Paper | Black (data-look; look.css), with independent agent pills and cards.
// - Highlight: the same position in the palette for the chosen pill style.
// - System | Instrument Sans | Terminal | Editorial (data-type and data-ui-type in look.css): reading and interface type on this device.
// - Quiet | Vivid (data-agent-colors; agent-colors.css): how strongly agents' cards and names are tinted.
// - Light on | Light off (data-pointer-light; pointer-light.mjs, 1010): pointer passages, independent of keyboard outlines.
// - Fold on swipe (data-fold-on-swipe): in one dossier, opt in to folding individual messages.
// - The middle column's colour (data-bench; look.css, 1001): Slate, the default, Graphite, or the look's own third,
//   Midnight in Bookends and Umber in Paper (1011), each drawn for the look and theme in use. The switch shows
//   its three colours as swatches; a third chosen stays the third when the look changes.
const root = document.documentElement;
const get = key => { try { return localStorage.getItem(key); } catch (_) { return null; } };
const put = (key, v) => { try { v ? localStorage.setItem(key, v) : localStorage.removeItem(key); } catch (_) {} };
const HIGHLIGHTS = {
  strong: ['Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Violet', 'White'],
  soft: ['Salmon', 'Apricot', 'Butter', 'Sage', 'Sky', 'Lavender', 'White'],
};
const DEFAULT_HIGHLIGHT = '2';
const instrumentSans = ['instrument-sans', 'Instrument Sans', 'A clean sans with more character'];
const SWITCHES = [
  { key: 'theseus-look', attr: 'look', label: 'Look', choices: [
    ['', 'Bookends', 'Black rail and Notebook, the conversation lit between them'], ['paper', 'Paper', 'The Notebook is paper'],
    ['black', 'Black', 'Black and grey surfaces']] },
  { key: 'theseus-agent-pills', attr: 'agentPills', label: 'Agent names', choices: [
    ['', 'Color', 'Use agent colours for name pills'], ['grey', 'Grey', 'Use grey agent pills']] },
  { key: 'theseus-highlight', attr: 'highlight', label: 'Highlight',
    choices: HIGHLIGHTS.strong.map((label, index) => [String(index), label, label]) },
  { key: 'theseus-agent-cards', attr: 'agentCards', label: 'Agent cards and folders', choices: [
    ['', 'Color', 'Use agent colours for cards and folders'], ['grey', 'Grey', 'Use grey agent cards and folders']] },
  { key: 'theseus-type', attr: 'type', label: 'Type', choices: [
    ['', 'System', 'The Mac’s system type'], instrumentSans,
    ['terminal', 'Terminal', 'One monospace size, like a terminal'],
    ['editorial', 'Editorial', 'A reading serif for words']] },
  { key: 'theseus-agent-colors', attr: 'agentColors', label: 'Agent colors', choices: [
    ['', 'Quiet', 'Agents in deep, even tints that sit low on the page'], ['vivid', 'Vivid', 'Agents in lighter, more colorful tints']] },
  { key: 'theseus-pointer-light', attr: 'pointerLight', label: 'Passage lighting under the pointer', choices: [
    ['', 'Light on', 'Light passages under the pointer'], ['off', 'Light off', 'Keep pointer passage lighting off; keyboard outlines stay on']] },
  { key: 'theseus-light-colour', attr: 'lightColour', label: 'Passage lighting colour', choices: [
    ['lighter', 'lighter', 'A lighter field behind the passage'], ['', 'Middle', 'The existing passage colour'], ['darker', 'darker', 'A darker field behind the passage']] },
  { key: 'theseus-one-outcome', attr: 'oneOutcome', label: 'One outcome at a time', choices: [
    ['', 'Off', 'Keep each outcome open or folded as you left it'], ['on', 'On', 'Choose outcome trees with initials']] },
  { key: 'theseus-fold-on-swipe', attr: 'foldOnSwipe', label: 'Fold on swipe', choices: [
    ['', 'Off', 'Swipe anywhere in the dossier to move it'], ['on', 'On', 'Swipe a message to fold it or the dossier name to move the dossier']] },
  { key: 'theseus-bench', attr: 'bench', label: 'Middle colour', swatches: true, choices: [
    ['', 'Slate', 'Slate: the cool grey-green the middle column has always had'], ['graphite', 'Graphite', 'Graphite: a plain neutral grey'],
    ['umber', 'Umber', 'Umber: a warm brown-grey']] },
];
const THIRD = { bookends: ['midnight', 'Midnight', 'Midnight: a deep blue'], paper: ['umber', 'Umber', 'Umber: a warm brown-grey'] };
const thirds = Object.values(THIRD).map(([value]) => value);
const bench = SWITCHES.find(s => s.attr === 'bench');
const highlight = SWITCHES.find(s => s.attr === 'highlight');
const palette = () => root.dataset.agentPills === 'grey' ? HIGHLIGHTS.soft : HIGHLIGHTS.strong;
for (const s of SWITCHES) {
  const saved = get(s.key), known = [...s.choices.map(([v]) => v), ...(s === bench ? thirds : [])];
  s.value = known.includes(saved) ? saved : s === highlight ? DEFAULT_HIGHLIGHT : '';
}
const apply = s => {
  if (s === highlight) return;
  // Even an unused data-type makes Chromium consider Terminal's page-wide
  // rules on every keystroke. Keep the UI-only face off that selector path.
  if (s.attr === 'type') {
    if (s.value === instrumentSans[0]) {
      delete root.dataset.type;
      root.dataset.uiType = s.value;
      return;
    }
    delete root.dataset.uiType;
  }
  if (s.value) root.dataset[s.attr] = s.value;
  else delete root.dataset[s.attr];
};
// The middle colour's third choice is the look's own: a third chosen in one look is the other look's third there.
const fitBench = () => {
  if (root.dataset.look === 'black') {
    // Keep the saved third swatch selected for a later reset and Undo.
    if (thirds.includes(bench.value)) bench.choices[2] = bench.value === 'midnight' ? THIRD.bookends : THIRD.paper;
    delete root.dataset.bench;
    return;
  }
  bench.choices[2] = THIRD[root.dataset.look === 'paper' ? 'paper' : 'bookends'];
  if (thirds.includes(bench.value) && bench.value !== bench.choices[2][0]) { bench.value = bench.choices[2][0]; put(bench.key, bench.value); }
  apply(bench);
};
const fitLook = () => {
  fitBench();
  root.dataset.highlight = palette()[Number(highlight.value)].toLowerCase();
};
SWITCHES.forEach(apply);
// A saved face may start its regular Latin request as the page applies the choice.
if (root.dataset.uiType === instrumentSans[0] && document.head) {
  const sheet = document.querySelector('link[href*="/look.css"]');
  if (sheet) {
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'font';
    link.type = 'font/woff2';
    link.crossOrigin = 'anonymous';
    link.href = new URL('./fonts/instrument-sans/instrument-sans-latin-normal.woff2', sheet.href).href;
    document.head.append(link);
  }
}
fitLook();
const paint = s => {
  if (s.typeHelp) {
    const text = s.value === instrumentSans[0] ? instrumentSans[2] : s.typeSummary;
    if (s.typeHelp.textContent !== text) s.typeHelp.textContent = text;
  }
  if (s === highlight && s.el) {
    const labels = palette();
    const family = labels === HIGHLIGHTS.soft ? 'Soft · with grey pills' : 'Strong · with agent pills';
    s.el.setAttribute('aria-label', `Highlight, ${family}`);
    s.el.querySelectorAll('button').forEach((button, index) => {
      const label = labels[index];
      button.dataset.highlight = label.toLowerCase();
      button.setAttribute('aria-label', label);
    });
  }
  if (s === bench && s.el) s.el.hidden = root.dataset.look === 'black';
  if (s.attr === 'lightColour' && s.el) s.el.hidden = root.dataset.pointerLight === 'off';
  if (s.swatches) s.el?.querySelectorAll('button').forEach((b, i) => {
    const [value, label, tip] = s.choices[i]; b.dataset.value = value; b.setAttribute('aria-label', label); b.setAttribute('aria-description', tip);
  });
  s.el?.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.value === s.value)));
};
// An in-place move copies the dialog without listeners. Move the original
// controls into their new rows and discard the inert copies.
function mount() {
  if (SWITCHES.every(s => s.el?.isConnected)) return;
  const foot = document.querySelector('#settings-dialog') ?? document.querySelector('.rail-foot');
  if (!foot) return;
  for (const s of SWITCHES) {
    const row = s.attr === 'lightColour' ? 'pointerLight' : s.attr;
    const host = foot.querySelector(`[data-pref="${row}"]`) ?? foot;
    if (s.el?.parentElement === host) continue;
    if (s.attr === 'type') {
      s.typeHelp = host.querySelector('#pref-type');
      s.typeSummary ??= s.typeHelp?.textContent;
    }
    for (const copy of foot.querySelectorAll(`.look-switch[data-switch="${s.attr}"]`)) copy.remove();
    if (!s.el) {
      s.el = document.createElement('span');
      s.el.className = 'look-switch'; s.el.dataset.switch = s.attr; s.el.setAttribute('role', 'group'); s.el.setAttribute('aria-label', s.label);
      s.el.setAttribute('aria-describedby', 'pref-' + row);
      if (s.attr === 'type') {
        s.el.dataset.choiceCount = String(s.choices.length);
        // The visible hint changes with the selection. Keep the previous wording and every choice searchable.
        const formerHint = "The typeface for words: the Mac's own, monospace, or a reading serif.";
        s.el.dataset.searchTerms = [formerHint, ...s.choices.map(([, label]) => label)].join(' · ');
      }
      for (const [value, label, tip] of s.choices) {
        const button = document.createElement('button');
        button.type = 'button'; button.dataset.value = value;
        if (!s.swatches && s !== highlight) button.setAttribute('aria-description', tip);
        if (s === highlight) button.className = 'highlight-swatch';
        else if (s.swatches) { button.className = 'look-swatch'; button.setAttribute('aria-label', label); }
        else button.textContent = label;
        button.addEventListener('click', () => { s.value = button.dataset.value; put(s.key, s.value); apply(s); fitLook(); SWITCHES.forEach(paint); });
        s.el.append(button);
      }
    }
    paint(s); host.append(s.el);
  }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
new MutationObserver(mount).observe(root, { childList: true, subtree: true });

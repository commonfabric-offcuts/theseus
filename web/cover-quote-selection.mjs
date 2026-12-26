// A cover selection opens the existing reply under the dossier's root.
import { DossierSelectionQuote } from './dossier-selection-quote.mjs';
import { swipeLanding } from './after-paint.mjs';
import { coverPeekSpan, coverQuoteSource } from './dossier-cover.mjs';
import { paintLitField, passageAt } from './feed-passages.mjs';
import { copyDrawnPassage, drawnText, sourcePosition, tableSourceSpan } from './message-format.mjs';
import { LightTableRows } from './light-table-rows.mjs';
import { clearLitField, lineDistance } from './lit-field.mjs';
import { observePointerLight, pointerLight } from './pointer-light.mjs';
import { chartQuoteMark, releaseChartQuoteSpan } from './release-chart.mjs';
import { copyKey, onMac } from './writing-input.mjs';

const FIELD = '[data-cover-quote-part]';
const PEEK = '[data-cover-peek-part]';
const LIGHT = 'cover-lit-passage';
const SHAPED_ROW = '.cover-slot-box,.cover-track-step,.cover-bar-readout';
const PASSAGE_CONTEXT = '.cover-section,.cover-criterion';
const CONTROL = 'button,input,textarea,select,[contenteditable],[role=button]';
const RETURN_CONTROL = CONTROL + ',summary,a[href]';
// Evidence toggles carry the authored link range and code Copy controls
// have zero source length. A selection can cross both without activating them.
const RANGE_CONTROL = ':is(' + CONTROL + '):not(.cover-evidence-toggle):not(.fence-copy):not(.inline-code-copy)';
const element = node => node?.nodeType === 1 ? node : node?.parentElement;
const fieldNames = { stands: 'Where it stands', wait: 'Waiting', default: 'Default', payload: 'Payload', decision: 'Decided' };

function yieldsToPassage(passage, control) {
  return control.matches('.cover-visual-more') && control.previousElementSibling?.contains(passage);
}

function selectionSection(words, range) {
  if (words.dataset.coverPeekPart === 'section.how') return 'How';
  const field = fieldNames[words.dataset.coverQuotePart?.split('.')[0]];
  if (field && field !== fieldNames.stands) return field;
  const label = words.closest('.cover-structured-section')?.querySelector('.cover-section-heading > .cover-section-label') ??
    words.closest('.cover-criterion')?.querySelector('.cover-label');
  if (label) return label.textContent;
  const section = element(range.commonAncestorContainer)?.closest('.cover-section');
  const summary = section && words.contains(section) ? section.querySelector(':scope > .cover-section-heading') : null;
  const heading = (summary?.querySelector(':scope > .md-heading') ?? summary)?.textContent.trim();
  const name = heading?.replace(/\s+/g, ' ') || field || fieldNames.stands;
  return Array.from(name).slice(0, 160).join('').trimEnd();
}

function pointed(words, target, doc, x, y) {
  const chart = releaseChartQuoteSpan(target);
  if (chart && !target.closest('.release-chart-quote')) {
    const range = doc.createRange();
    range.selectNodeContents(chart.readout);
    return { span: chart.span, range };
  }
  if (target.closest(CONTROL + ',a[href]')) return null;
  const span = coverPeekSpan(words);
  if (span) {
    const range = doc.createRange();
    range.selectNodeContents(words);
    return Number.isFinite(lineDistance(range, words, x, y)) ? { span, range } : null;
  }
  if (target.closest('summary')) return null;
  const shape = target.closest(SHAPED_ROW);
  const rowSpan = shape && words.contains(shape) && tableSourceSpan(shape);
  if (rowSpan && !shape.querySelector(RANGE_CONTROL)) {
    const range = doc.createRange();
    range.selectNodeContents(shape);
    return { span: rowSpan, range, shape };
  }
  const hit = passageAt(words, doc, x, y, target);
  return hit && ![...words.querySelectorAll(RANGE_CONTROL + ',summary')].some(control => hit.range.intersectsNode(control)) ? hit : null;
}

function selected(words, doc) {
  const selection = doc.getSelection();
  if (selection?.rangeCount !== 1 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const startReadout = element(range.startContainer)?.closest('.chart-readout');
  const endReadout = element(range.endContainer)?.closest('.chart-readout');
  if (startReadout !== endReadout) return null;
  if (!words.contains(range.startContainer) || !words.contains(range.endContainer) ||
      [...words.querySelectorAll(RANGE_CONTROL)].some(control => range.intersectsNode(control))) return null;
  const body = drawnText(words), start = sourcePosition(range.startContainer, range.startOffset);
  const end = sourcePosition(range.endContainer, range.endOffset, true);
  if (typeof body !== 'string' || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > body.length || end <= start) return null;
  const text = body.slice(start, end);
  return text.trim() ? { start, end, text, section: selectionSection(words, range) } : null;
}

export function installCoverQuote({ host, floatingHost, readerHost, agentDayHost, template, available, quote, copy }) {
  const doc = host.ownerDocument, win = doc.defaultView;
  const entryOf = node => element(node)?.closest(FIELD);
  const activeHost = node => {
    if (doc.querySelector('.message-menu-list')) return null;
    const dialogs = doc.querySelectorAll('dialog[open]');
    if (dialogs.length === 0) {
      const target = element(node);
      if (agentDayHost?.contains(target)) return agentDayHost;
      return floatingHost?.contains(target) ? floatingHost : host;
    }
    if (dialogs.length === 1 && readerHost?.closest('dialog') === dialogs[0]) return readerHost;
    return null;
  };
  const choose = (words, excerpt, fromReturn = false, chartWords) => {
    const surface = activeHost(words), source = coverQuoteSource(words), body = drawnText(words);
    if (!source || !surface?.contains(words) || !available(source, surface) || typeof body !== 'string' ||
        body.slice(excerpt.start, excerpt.end) !== excerpt.text ||
        excerpt.revision !== undefined && source.revision !== excerpt.revision) return;
    // JavaScript selections count UTF-16 units. Core slices Unicode code points.
    const start = Array.from(body.slice(0, excerpt.start)).length;
    const end = start + Array.from(excerpt.text).length;
    doc.getSelection()?.removeAllRanges();
    return quote({ source, start, end, excerpt: excerpt.text, section: excerpt.section }, {
      fromReader: surface === readerHost, fromAgentDay: surface === agentDayHost, fromReturn, chartWords,
    });
  };
  const quoteChart = (target, fromReturn = false) => {
    const chart = releaseChartQuoteSpan(target), words = entryOf(target);
    const source = words && coverQuoteSource(words);
    const surface = activeHost(target);
    if (!chart || !source || !surface?.contains(words) || !available(source, surface)) return false;
    choose(words, { ...chart.span, section: fieldNames.stands }, fromReturn, chart.quoteWords);
    return true;
  };
  const chartClick = event => {
    const button = element(event.target)?.closest('.release-chart-quote');
    if (button && quoteChart(button)) event.stopPropagation();
  };
  readerHost?.addEventListener('click', chartClick);
  agentDayHost?.addEventListener('click', chartClick);
  for (const surface of [host, floatingHost].filter(Boolean)) {
    surface.addEventListener('click', chartClick);
    const shareWithAgentDay = surface === host && agentDayHost;
    new DossierSelectionQuote({ host: shareWithAgentDay ? host.parentElement : surface,
      template, entryOf, selected: words => selected(words, doc),
      eligible: (_id, words) => {
        const source = coverQuoteSource(words), active = activeHost(words);
        return source && (active === surface || shareWithAgentDay && active === agentDayHost) && available(source, active);
      },
      quote: (_id, words, excerpt) => choose(words, excerpt),
      surface: {
        pillId: surface === host ? 'cover-quote-selection' : 'floating-cover-quote-selection',
        cardOf: words => words, wordsOf: words => words,
        idOf: words => coverQuoteSource(words)?.id, revisionOf: words => coverQuoteSource(words)?.revision,
        accepts: words => Boolean(coverQuoteSource(words)), uncovered: () => activeHost(surface) === surface,
      } });
  }

  const highlights = win.CSS?.highlights;
  const mac = onMac(win.navigator);
  let lit = null, fielded = null, paintedRow = null, shiftPress = false;
  const tableLight = new LightTableRows();
  const changes = new win.MutationObserver(() => clear());
  const sizes = new win.ResizeObserver(() => paintBand());
  function paintBand() {
    clearLitField(fielded, doc, LIGHT);
    fielded = null;
    if (lit?.band) fielded = paintLitField(lit.range, lit.words, LIGHT);
  }
  function clear() {
    if (!lit) return;
    lit = null;
    highlights.delete(LIGHT);
    tableLight.clear();
    clearPaint();
    changes.disconnect();
    sizes.disconnect();
  }
  function clearPaint() {
    clearLitField(fielded, doc, LIGHT);
    fielded = null;
    paintedRow?.classList.remove('cover-light-row');
    paintedRow = null;
  }
  observePointerLight(doc, clear);
  function point(event, pressing = false) {
    const target = element(event.target), cover = target?.closest('.dossier-cover');
    if (!cover || event.pointerType === 'touch' || (!pressing && event.buttons) || !pointerLight(doc) ||
        !highlights || typeof win.Highlight !== 'function' ||
        doc.getSelection()?.isCollapsed === false) { clear(); return; }
    const surface = activeHost(target);
    if (!surface?.contains(cover)) { clear(); return; }
    // WebKit can report a pointer move when the next cover slides under
    // a stationary pointer. Do not hit-test a passage in the moving feed.
    if (!pressing && surface === host && swipeLanding(win)) { clear(); return; }
    if (lit && lit.cover !== cover) clear();
    const words = target.closest(FIELD + ',' + PEEK);
    if (!words) {
      const context = target.closest(PASSAGE_CONTEXT);
      if (!context || lit?.words.closest(PASSAGE_CONTEXT) !== context) clear();
      return;
    }
    const source = coverQuoteSource(words);
    if (!source || !available(source, surface)) { clear(); return; }
    const hit = pointed(words, target, doc, event.clientX, event.clientY);
    if (!hit) { if (lit?.words !== words || target.closest(RETURN_CONTROL)) clear(); return; }
    const row = hit.span.row;
    const control = doc.activeElement?.closest(RETURN_CONTROL);
    if ((row || hit.shape) && control && !yieldsToPassage(target, control)) { clear(); return; }
    const anchor = event.shiftKey && row && lit?.words === words &&
      lit.anchor.row?.closest('.md-table') === row.closest('.md-table') ? lit.anchor : hit.span;
    if (pressing && anchor === hit.span) { clear(); return false; }
    const start = Math.min(anchor.start, hit.span.start), end = Math.max(anchor.end, hit.span.end);
    const body = drawnText(words), selection = body.slice(start, end);
    const text = row ? selection : selection.trimEnd();
    if (!text.trim()) { clear(); return; }
    if (lit?.words === words && lit.excerpt.start === start && lit.excerpt.end === start + text.length &&
        lit.excerpt.revision === source.revision && lit.anchor.start === anchor.start) return Boolean(row);
    const range = hit.range;
    if (anchor !== hit.span) {
      const first = anchor.start <= hit.span.start ? anchor.row : row;
      const last = first === row ? anchor.row : row;
      range.setStartBefore(first);
      range.setEndAfter(last);
    }
    if (!lit) {
      changes.observe(cover, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-cover-quote-revision'] });
      changes.observe(cover.parentElement, { childList: true, attributes: true, attributeFilter: ['open', 'data-cover-closed', 'hidden', 'inert'] });
    }
    lit = { cover, words, anchor, range, target, band: !hit.shape && !row, excerpt: { start, end: start + text.length, text,
      revision: source.revision, section: selectionSection(words, range) } };
    tableLight.paint(words, lit.excerpt);
    clearPaint();
    if (hit.shape) {
      paintedRow = hit.shape;
      paintedRow.classList.add('cover-light-row');
    } else paintBand();
    sizes.disconnect();
    sizes.observe(words);
    sizes.observe(cover);
    highlights.set(LIGHT, new win.Highlight(range));
    return Boolean(row);
  }
  doc.addEventListener('pointermove', event => point(event), { passive: true });
  doc.addEventListener('pointerdown', event => {
    shiftPress = event.shiftKey && event.button === 0 && lit?.anchor.row && point(event, true);
    if (shiftPress) { event.preventDefault(); return; }
    // A plain click in the lit words can place a caret without taking the
    // passage away. A drag still clears the light on movement or selection.
    const target = element(event.target);
    const inside = lit && event.pointerType !== 'touch' && event.button === 0 &&
      !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey &&
      target?.closest(FIELD + ',' + PEEK) === lit.words && !target.closest(RETURN_CONTROL) &&
      Number.isFinite(lineDistance(lit.range, lit.words, event.clientX, event.clientY));
    if (!inside) clear();
  }, true);
  doc.addEventListener('click', event => {
    if (!shiftPress) return;
    shiftPress = false;
    event.preventDefault(); event.stopPropagation();
  }, true);
  doc.addEventListener('pointercancel', () => { shiftPress = false; clear(); }, true);
  doc.addEventListener('pointerleave', clear);
  doc.addEventListener('focusin', clear);
  doc.addEventListener('scroll', clear, { capture: true, passive: true });
  doc.addEventListener('visibilitychange', clear);
  doc.addEventListener('selectionchange', () => { if (lit && doc.getSelection()?.isCollapsed === false) clear(); });
  win.addEventListener('blur', clear);
  win.addEventListener('resize', paintBand);

  doc.addEventListener('keydown', event => {
    const returning = event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    const copying = copyKey(event, mac);
    if ((!returning && !copying) || event.defaultPrevented || event.isComposing || event.repeat) return;
    const target = element(event.target), selection = doc.getSelection();
    const surface = activeHost(selection?.isCollapsed === false ? selection.anchorNode : lit?.words ?? target);
    if (!surface || !available(undefined, surface)) return;
    const control = target?.closest(RETURN_CONTROL);
    if (returning && selection?.isCollapsed !== false) {
      const pointed = pointerLight(doc) ? surface.querySelector(`:is(${chartQuoteMark}):hover`) : null;
      // A cover control can keep focus when the reader points at a bar in
      // that cover. A writing control or a control elsewhere keeps Return.
      const cover = pointed?.closest('.dossier-cover');
      const keepsReturn = control && (!cover?.contains(control) ||
        control.matches('input,textarea,select,[contenteditable]') ||
        (pointed.contains(control) && control.matches('a[href]')));
      const focused = target?.matches(chartQuoteMark) ? target : null;
      if ((!keepsReturn && quoteChart(pointed, true)) || quoteChart(focused, true)) {
        event.preventDefault(); event.stopImmediatePropagation(); return;
      }
    }
    if (control && (!returning || !yieldsToPassage(lit?.target, control))) return;
    const words = entryOf(selection?.anchorNode);
    const field = returning && words && surface.contains(words) && coverQuoteSource(words);
    const picked = field && selected(words, doc);
    const source = lit && coverQuoteSource(lit.words);
    const hover = lit && selection?.isCollapsed !== false && pointerLight(doc) && source?.revision === lit.excerpt.revision &&
      available(source, surface) && surface.contains(lit.words) && lit.range.getClientRects().length ? lit : null;
    if (control && !hover) return;
    if (!field && !hover) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (picked) choose(words, picked, true);
    else if (hover && returning) { clear(); choose(hover.words, hover.excerpt, true); }
    else if (hover && copying) {
      const words = tableLight.copied() ?? copyDrawnPassage(hover.words, hover.excerpt.start, hover.excerpt.end);
      if (words) copy(words);
    }
  }, { capture: true });
}

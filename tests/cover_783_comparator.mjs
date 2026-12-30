import assert from 'node:assert/strict';
import { assertLook783 } from './cover_783_oracle.mjs';

export function assertFailure783(error, phase, at) {
  const wanted = {
    original: ['783.first-child', false, true],
    'wrong-order': ['783.first-child', false, true],
    // The archived flat Build painted the folder color without a shadow.
    flat: ['783.panel', at.folderBackground, 'rgb(9, 11, 11)'],
    'wrong-background': ['783.panel', 'rgb(255, 255, 255)', 'rgb(9, 11, 11)'],
    'wrong-border': ['783.border-top', '2px solid rgb(37, 45, 44)', '1px solid rgb(37, 45, 44)'],
    'outer-shadow': ['783.shadow', at.shadow, 'none'],
  }[phase];
  assert.ok(wanted, '783 known negative Build phase');
  assert.ok(error instanceof assert.AssertionError, '783 intended AssertionError required');
  assert.equal(error.code, 'ERR_ASSERTION', '783 assertion code');
  assert.equal(error.oracle783, wanted[0], '783 stable oracle identity');
  assert.equal(error.operator, 'strictEqual', '783 assertion operator');
  assert.deepEqual(error.actual, wanted[1], '783 assertion actual');
  assert.deepEqual(error.expected, wanted[2], '783 assertion expected');
  assert.notDeepEqual(error.actual, error.expected, '783 an actual mismatch');
  if (phase === 'flat') assert.ok(at.folderBackground, '783 archived folder color measured');
  if (phase === 'outer-shadow') {
    assert.match(error.actual, /(?:^|\s)0(?:px)? 8px 12px(?:\s|$)/);
    assert.doesNotMatch(error.actual, /inset/);
  }
  return { oracle783: error.oracle783, code: error.code, actual: error.actual, expected: error.expected, operator: error.operator };
}

export function assertBuild783(at, phase) {
  if (phase === 'restored') { assertLook783(at); return { restored: true }; }
  let caught;
  try { assertLook783(at); } catch (error) { caught = error; }
  return assertFailure783(caught, phase, at);
}

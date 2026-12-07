// Unit tests for the decision rule and the plain-English explanation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, explain, stageStatus } from '../src/pipeline/decide.js';

const check = (id, outcome, stage = 'amounts', summary = `${id} summary.`) => ({ id, outcome, stage, title: id, summary });

test('any block wins over review and pass', () => {
  const d = decide([check('VEN-01', 'pass'), check('AMT-05', 'review'), check('DUP-01', 'block')]);
  assert.equal(d.outcome, 'blocked');
  assert.deepEqual(d.blocking, ['DUP-01']);
  assert.deepEqual(d.reasons, ['DUP-01']);
});

test('review when nothing blocks but something needs a person', () => {
  const d = decide([check('VEN-01', 'pass'), check('AMT-05', 'review'), check('EXT-03', 'review')]);
  assert.equal(d.outcome, 'review');
  assert.deepEqual(d.reviewing, ['AMT-05', 'EXT-03']);
});

test('approved only when nothing blocks or needs review', () => {
  const d = decide([check('VEN-01', 'pass'), check('ACC-01', 'info'), check('PO-05', 'not_evaluated')]);
  assert.equal(d.outcome, 'approved');
  assert.equal(d.label, 'Approved for payment');
});

test('stage status', () => {
  assert.equal(stageStatus([]), 'pass');
  assert.equal(stageStatus([check('A', 'pass'), check('B', 'review')]), 'review');
  assert.equal(stageStatus([check('A', 'review'), check('B', 'block')]), 'block');
  assert.equal(stageStatus([check('A', 'not_evaluated')]), 'skipped');
});

test('approved explanation never says the invoice was paid', () => {
  const checks = [check('VEN-01', 'pass', 'vendor')];
  const e = explain({ decision: decide(checks), checks, fields: {}, vendor: null, po: null, poComparison: null, totals: { lineCount: 0 } });
  assert.match(e.headline, /no payment has been made/i);
  assert.doesNotMatch(e.headline, /\bhas been paid\b/i);
});

test('review explanation names each flag and says nothing was guessed', () => {
  const checks = [check('EXT-02', 'review', 'extracted'), check('PO-01', 'review', 'po')];
  const e = explain({ decision: decide(checks), checks, fields: {}, vendor: null, po: null, poComparison: null, totals: { lineCount: 0 } });
  assert.match(e.headline, /2 checks/);
  assert.match(e.headline, /required fields missing/);
  assert.match(e.headline, /no confident PO match/);
  assert.match(e.headline, /did not guess/);
});

test('amounts step is grey, not green, when no PO comparison ran', () => {
  const checks = [check('AMT-01', 'pass'), check('AMT-05', 'not_evaluated')];
  const e = explain({ decision: decide(checks), checks, fields: {}, vendor: null, po: null, poComparison: null, totals: { lineCount: 0 } });
  const step = e.steps.find((s) => s.stage === 'amounts');
  assert.equal(step.status, 'skipped');
  assert.match(step.text, /never compared to a guessed PO/);
});

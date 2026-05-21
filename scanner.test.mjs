import test from 'node:test';
import assert from 'node:assert/strict';
import { bo3SeriesProb, calcEv, eloWinProb, estimateMatch } from './scanner.mjs';

test('eloWinProb is 50% for equal ratings', () => {
  assert.equal(eloWinProb(1600, 1600), 0.5);
});

test('bo3SeriesProb keeps symmetry after normalization', () => {
  const p = bo3SeriesProb(0.6);
  const q = bo3SeriesProb(0.4);
  assert.ok(Math.abs((p + q) - 1) < 1e-12);
  assert.ok(p > 0.6);
});

test('calcEv matches Polymarket binary payoff formula', () => {
  assert.ok(Math.abs(calcEv(0.6, 0.5) - 0.1) < 1e-12);
  assert.equal(calcEv(0.5, 0.5), 0);
});

test('estimateMatch uses configured Elo aliases', () => {
  const estimate = estimateMatch('BNK FEARX', 'Hanwha Life Esports');
  assert.equal(estimate.confidence, 'high');
  assert.ok(estimate.probA < 0.5);
});

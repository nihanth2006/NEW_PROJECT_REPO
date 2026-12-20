import test from 'node:test';
import assert from 'node:assert/strict';
import { newMarginScenarios } from './newMarginScenarios';

test('30% and 40% target prices from a known cost', () => {
  const [a, b] = newMarginScenarios(70, 100);
  assert.equal(a.pricePerKg, 100);
  assert.equal(a.batchRevenue, 10000);
  assert.equal(a.batchProfit, 3000);
  assert.equal(b.pricePerKg, 116.67);
});
test('missing or zero cost yields null, never a guessed price', () => {
  for (const c of [null, undefined, 0, NaN]) {
    for (const s of newMarginScenarios(c as any, 50)) assert.equal(s.pricePerKg, null);
  }
});
test('unknown produced kg keeps price but no batch totals', () => {
  const [a] = newMarginScenarios(70, null);
  assert.equal(a.pricePerKg, 100);
  assert.equal(a.batchRevenue, null);
});
test('invalid target margin is rejected as null', () => {
  assert.equal(newMarginScenarios(70, 10, [100])[0].pricePerKg, null);
});

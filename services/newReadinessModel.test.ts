import test from 'node:test';
import assert from 'node:assert/strict';
import { checklistFor, describeDays, filterReadiness, mapReadinessProduct, validateCostInput, validateOpeningStock } from './newReadinessModel';

const raw = (o: any = {}) => ({ productId: 'p1', productName: 'Andhra Avakaya', categoryId: 'c', shelfLifeStatus: 'PENDING_VALIDATION', shelfLifeDays: null, maturationStatus: 'PENDING_VALIDATION', maturationDays: null,
  manufacturerName: null, manufacturerApproved: false, ingredientsTotal: 6, ingredientsPriced: 0, ingredientsInStock: 0, costInputsPending: 0,
  checks: { shelfLifeValidated: false, maturationValidated: false, evidenceRecorded: false, templateVerified: false, manufacturerAssigned: false, recipeApproved: false, packagingCostApproved: false, labourCostApproved: false, ingredientPricesComplete: false, openingStockPresent: false },
  missing: ['shelfLifeValidated'], completionPct: 0, readyForProduction: false, ...o });

test('unvalidated days are never shown as zero', () => {
  assert.equal(describeDays(null, 'PENDING_VALIDATION'), 'Not validated');
  assert.equal(describeDays(0, 'PENDING_VALIDATION'), 'Not validated');
  assert.equal(describeDays(365, 'VALIDATED'), '365 days');
});
test('mapping keeps NULL values null', () => {
  const p = mapReadinessProduct(raw());
  assert.equal(p.shelfLifeDays, null);
  assert.equal(p.manufacturerName, null);
});
test('filters', () => {
  const a = mapReadinessProduct(raw());
  const b = mapReadinessProduct(raw({ productId: 'p2', productName: 'Gongura', readyForProduction: true, checks: { ...raw().checks, manufacturerAssigned: true, recipeApproved: true, shelfLifeValidated: true, maturationValidated: true, packagingCostApproved: true, labourCostApproved: true, ingredientPricesComplete: true, openingStockPresent: true } }));
  assert.equal(filterReadiness([a, b], 'ready').length, 1);
  assert.equal(filterReadiness([a, b], 'no-manufacturer').length, 1);
  assert.equal(filterReadiness([a, b], 'missing-validation').length, 1);
  assert.equal(filterReadiness([a, b], 'all', 'gong').length, 1);
});
test('checklist lists all ten items with details', () => {
  const l = checklistFor(mapReadinessProduct(raw()));
  assert.equal(l.length, 10);
  assert.equal(l.find((x) => x.key === 'manufacturerAssigned')!.detail, 'Unassigned');
  assert.equal(l.find((x) => x.key === 'ingredientPricesComplete')!.detail, '0 of 6 ingredients priced');
  assert.ok(l.every((x) => x.done === false));
});
test('cost validation: blank/zero/negative/no evidence rejected', () => {
  assert.equal(validateCostInput({ amount: '', evidence: 'Invoice INV-100' }).ok, false);
  assert.equal(validateCostInput({ amount: '0', evidence: 'Invoice INV-100' }).ok, false);
  assert.equal(validateCostInput({ amount: '-3', evidence: 'Invoice INV-100' }).ok, false);
  assert.equal(validateCostInput({ amount: 'abc', evidence: 'Invoice INV-100' }).ok, false);
  assert.equal(validateCostInput({ amount: '12.5', evidence: 'short' }).ok, false);
  const ok = validateCostInput({ amount: '12.5', evidence: 'Invoice INV-100' });
  assert.equal(ok.ok, true);
});
test('opening stock validation: unit cost blank stays null, expired refused', () => {
  const base = { materialKey: 'x', quantity: '10', unitCost: '', evidence: 'Count sheet 1 by A', expiry: '' };
  const r = validateOpeningStock(base, new Date('2026-12-19'));
  assert.ok(r.ok && r.unitCost === null && r.expiry === null);
  assert.equal(validateOpeningStock({ ...base, quantity: '0' }).ok, false);
  assert.equal(validateOpeningStock({ ...base, unitCost: '0' }).ok, false);
  assert.equal(validateOpeningStock({ ...base, evidence: 'x' }).ok, false);
  assert.equal(validateOpeningStock({ ...base, expiry: '2026-01-01' }, new Date('2026-12-19')).ok, false);
  assert.equal(validateOpeningStock({ ...base, expiry: '31/12/2027' }).ok, false);
  assert.equal(validateOpeningStock({ ...base, materialKey: '' }).ok, false);
});

test('data-entry guards reject typo-sized, comma-formatted and over-precise numbers (no values are invented)', () => {
  const base = { materialKey: 'x', quantity: '10', unitCost: '', evidence: 'Count sheet CS-1', expiry: '' };
  assert.equal(validateCostInput({ amount: '1,250', evidence: 'Invoice INV-100' }).ok, false);
  assert.equal(validateCostInput({ amount: '12.345', evidence: 'Invoice INV-100' }).ok, false);
  assert.equal(validateCostInput({ amount: '12.34', evidence: 'Invoice INV-100' }).ok, true);
  assert.equal(validateOpeningStock({ ...base, quantity: '1,000' }).ok, false);
  assert.equal(validateOpeningStock({ ...base, quantity: '1.2345' }).ok, false);
  assert.equal(validateOpeningStock({ ...base, quantity: '1000000000' }).ok, false);
  assert.equal(validateOpeningStock({ ...base, unitCost: '9.999' }).ok, false);
  assert.equal(validateOpeningStock({ ...base, unitCost: '99999999' }).ok, false);
  assert.equal(validateOpeningStock({ ...base, quantity: '12.5', unitCost: '45.50' }).ok, true);
});

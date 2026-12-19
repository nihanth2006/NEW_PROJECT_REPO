// Pack size handling: a known pack size converts jars to kg; an unknown one is never assumed.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildDemandForecastReport, convertQuantityToKg } from './demandForecastingEngine';
import { calculatePackagedKgFromLines, estimatePlannedJars, parseJarGrams } from './productionBatchEngine';
import type { FinishedBatchInventoryLot } from '../types';

describe('parseJarGrams', () => {
  it('reads grams and kilograms from a known label', () => {
    assert.equal(parseJarGrams('500 g'), 500);
    assert.equal(parseJarGrams('250g'), 250);
    assert.equal(parseJarGrams('1 kg'), 1000);
    assert.equal(parseJarGrams('0.5 kg'), 500);
  });
  it('returns null when the label has no usable size (no 500 g default)', () => {
    assert.equal(parseJarGrams(''), null);
    assert.equal(parseJarGrams('family pack'), null);
    assert.equal(parseJarGrams(undefined as unknown as string), null);
  });
});

describe('estimatePlannedJars', () => {
  it('computes jars for a known pack size', () => {
    assert.equal(estimatePlannedJars(10, '500 g'), 20);
  });
  it('returns null for an unknown pack size', () => {
    assert.equal(estimatePlannedJars(10, ''), null);
  });
});

describe('convertQuantityToKg', () => {
  it('converts jars with a known fallback pack size', () => {
    const r = convertQuantityToKg(3, 'jars', 'Mango Pickle', 500);
    assert.equal(r.quantityKg, 1.5);
    assert.equal(r.packGramsUsed, 500);
    assert.equal(r.packSizeUnknown, false);
  });
  it('uses a size written in the product name when present', () => {
    const r = convertQuantityToKg(4, 'jars', 'Mango Pickle 250g', null);
    assert.equal(r.quantityKg, 1);
    assert.equal(r.packSizeUnknown, false);
  });
  it('excludes jars with an unknown pack size from kg and says so', () => {
    const r = convertQuantityToKg(4, 'jars', 'Mango Pickle', null);
    assert.equal(r.quantityKg, 0);
    assert.equal(r.packGramsUsed, null);
    assert.equal(r.packSizeUnknown, true);
    assert.match(r.conversionNote, /pack size unknown/);
  });
  it('keeps native kg, grams and litres unaffected', () => {
    assert.equal(convertQuantityToKg(2, 'kg', 'x', null).quantityKg, 2);
    assert.equal(convertQuantityToKg(500, 'g', 'x', null).quantityKg, 0.5);
    assert.equal(convertQuantityToKg(2, 'L', 'x', null).packSizeUnknown, false);
  });
});

describe('calculatePackagedKgFromLines', () => {
  const line = (jarSize: string, acceptedJars: number) =>
    ({ jarSize, acceptedJars } as unknown as { jarSize: string; acceptedJars: number });
  it('counts known pack sizes and excludes unknown ones', () => {
    assert.equal(calculatePackagedKgFromLines([line('500 g', 4), line('', 10)] as never), 2);
  });
});

describe('buildDemandForecastReport with unknown pack size', () => {
  const lot = (id: string, productId: string, productName: string, jarSize: string, acceptedJars: number) =>
    ({
      id,
      batchId: `b-${id}`,
      productId,
      productName,
      jarSize,
      jarGrams: 0,
      acceptedJars,
      reservedJars: 0,
      soldJars: 0,
      sellingPrice: 0,
      manufacturingDate: '2026-01-01',
      expiryDate: '2027-01-01',
      batchCode: `B-${id}`,
      labelVersion: '',
      storageInstructions: '',
      shelfLifeLabel: '',
      releasedAt: '2026-01-02',
      releasedBy: 'qa',
      publishedToShop: false,
      status: 'Released',
    }) as unknown as FinishedBatchInventoryLot;

  it('flags a product whose finished lot has no pack size', () => {
    const report = buildDemandForecastReport({
      digitizedNotebooks: [],
      customerOrders: [],
      customerProducts: [],
      pickleRecipes: [],
      inventoryLots: [],
      finishedGoods: [],
      finishedInventoryLots: [
        lot('1', 'p-mango', 'Mango Pickle', '250 g', 10),
        lot('2', 'p-mystery', 'Mystery Pickle', '', 5),
      ],
      batches: [],
      supplierOrders: [],
      referenceDateIso: '2026-06-01',
    });
    assert.deepEqual(report.unknownPackSizeProducts, ['Mystery Pickle']);
    // The kg value of the unknown lot is excluded by construction (see convertQuantityToKg tests).
  });

  it('reports no unknown pack sizes when every lot has a size', () => {
    const report = buildDemandForecastReport({
      digitizedNotebooks: [],
      customerOrders: [],
      customerProducts: [],
      pickleRecipes: [],
      inventoryLots: [],
      finishedGoods: [],
      finishedInventoryLots: [lot('1', 'p-mango', 'Mango Pickle', '500 g', 2)],
      batches: [],
      supplierOrders: [],
      referenceDateIso: '2026-06-01',
    });
    assert.deepEqual(report.unknownPackSizeProducts, []);
  });
});

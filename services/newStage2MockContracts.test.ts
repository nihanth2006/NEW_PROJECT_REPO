// Contract tests: manufacturer forecasting, planner, reports and inventory must not read mock
// seeds or invent quantities. These read source text, so they fail as soon as a mock path returns.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

const FORECAST_SCREEN = 'app/manufacturer/demand-forecasting.tsx';
const PLANNER_SCREEN = 'app/manufacturer/newMonthlySalesPlanner.tsx';
const PLANNER_SERVICE = 'services/newMonthlySalesPlannerService.ts';
const BI_SERVICE = 'services/newBiAnalyticsService.ts';
const BI_SCREEN = 'app/manufacturer/newBiDashboard.tsx';
const STORE = 'store/useAppStore.ts';

// Store selector reads ("(s) => s.x" or "get().x"), not local variables with the same name.
const MOCK_STORE_FIELDS = [
  'batches',
  'inventoryLots',
  'finishedGoods',
  'supplierOrders',
  'pickleRecipes',
  'customerOrders',
  'customerProducts',
  'digitizedNotebooks',
];
const MOCK_STORE_READS = MOCK_STORE_FIELDS.flatMap((field) => [
  new RegExp(String.raw`\(s\) => s\.${field}\b`),
  new RegExp(String.raw`\bs\.${field}\b`),
  new RegExp(String.raw`\bget\(\)\.${field}\b`),
]);

describe('forecasting screen reads authoritative inputs only', () => {
  const src = read(FORECAST_SCREEN);
  it('loads inputs from the new_* forecast input service', () => {
    assert.ok(src.includes('loadManufacturerForecastInputs'));
    assert.ok(src.includes('failedForecastSources'));
  });
  it('does not read mock store seeds', () => {
    for (const re of MOCK_STORE_READS) assert.equal(re.test(src), false, `found ${re}`);
  });
  it('does not import mock data or query retired legacy tables directly', () => {
    assert.equal(/data\/mock/.test(src), false);
    assert.equal(/from\(['"](batches|inventory_lots|manufacturer_inventory_lots|finished_inventory_lots|supplier_orders|pickle_recipes)['"]\)/.test(src), false);
  });
  it('does not invent a batch size or a fallback recipe', () => {
    assert.equal(src.includes('recommendedKg: 500'), false);
  });
});

describe('monthly sales planner has no invented quantities or names', () => {
  const src = read(PLANNER_SCREEN);
  const banned = [
    'pickleRecipes[0]',
    ': 500',
    '1,028 kg',
    'Avakaya Mango',
    'May 2025',
    "'Garlic Pickle'",
    "'2027'",
    'totalKg: 157',
    '{10 + index * 2}',
  ];
  for (const token of banned) {
    it(`does not contain ${token}`, () => assert.equal(src.includes(token), false));
  }
  it('reads inputs from the service, not the store', () => {
    assert.ok(src.includes('loadManufacturerForecastInputs'));
    for (const re of MOCK_STORE_READS) assert.equal(re.test(src), false, `found ${re}`);
  });
});

describe('planner service carries no invented product names', () => {
  const src = read(PLANNER_SERVICE);
  it('does not default the best seller to a named pickle', () => {
    assert.equal(src.includes("'Garlic Pickle'"), false);
  });
});

describe('legacy slow-moving engine is removed', () => {
  it('file no longer exists', () => {
    assert.equal(existsSync(join(root, 'services/slowMovingStockEngine.ts')), false);
  });
});

describe('store seeds for manufacturer production data are empty', () => {
  const src = read(STORE);
  const mockSeeds = [
    'INITIAL_BATCHES',
    'INITIAL_MANUFACTURER_INVENTORY_LOTS',
    'INITIAL_FINISHED_GOODS',
    'INITIAL_PICKLE_RECIPES',
    'INITIAL_SUPPLIER_ORDERS',
    'INITIAL_SUPPLIER_INGREDIENTS',
    'INITIAL_QUALITY_RECORDS',
  ];
  for (const name of mockSeeds) {
    it(`does not seed from ${name}`, () => assert.equal(src.includes(name), false));
  }
});

describe('BI analytics never turns a failed read into silent zeros', () => {
  const src = read(BI_SERVICE);
  it('has no silent safeSelectTable helper', () => {
    assert.equal(src.includes('safeSelectTable'), false);
  });
  it('records failures with their kind and returns them', () => {
    assert.ok(src.includes('recordSelect'));
    assert.ok(src.includes('sourceErrors: failures'));
    assert.ok(src.includes('toSourceError'));
  });
  it('dashboard shows the source errors', () => {
    assert.ok(read(BI_SCREEN).includes('sourceErrors'));
  });
});

describe('prefill from forecast no longer writes a store draft from mock data', () => {
  it('store has no prefillBatchDraftFromForecast action', () => {
    assert.equal(read(STORE).includes('prefillBatchDraftFromForecast'), false);
  });
});

describe('no built-in 56-pickle catalogue or invented recipe values in active code', () => {
  it('BI engine does not fall back to the mock pickle list', () => {
    assert.equal(read('services/newBiAnalyticsEngine.ts').includes('ALL_56_PICKLES'), false);
  });
  it('recipe types no longer ship an in-memory mock recipe generator', () => {
    const src = read('services/newRecipeService.ts');
    assert.equal(src.includes('ALL_56_PICKLES'), false);
    assert.equal(src.includes('class NewRecipeService'), false);
    assert.equal(src.includes('newRecipeService'), false);
  });
  it('recipe adapters record missing shelf life and maturation as null, not 0', () => {
    const src = read('services/newManufacturerForecastAdapters.ts');
    assert.equal(src.includes('shelfLifeMonths: 0'), false);
    assert.equal(src.includes('defaultCuringDays: num(r.maturation_days)'), false);
  });
});

describe('pack size is never assumed', () => {
  it('parseJarGrams and the forecast engine do not default to 500 g', () => {
    const batch = read('services/productionBatchEngine.ts');
    const forecast = read('services/demandForecastingEngine.ts');
    assert.equal(/return 500;/.test(batch), false);
    assert.equal(forecast.includes("'500 g'"), false);
    assert.equal(/defaultPackGrams: 500\b/.test(forecast), false);
  });
  it('forecast screen shows the unknown pack size warning', () => {
    assert.ok(read(FORECAST_SCREEN).includes('Unknown pack size'));
  });
});

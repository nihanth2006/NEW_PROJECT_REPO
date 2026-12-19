// Pure helpers for the business-data readiness screens. Missing is missing: nothing here defaults, rounds up or invents a value.

export const NEW_READINESS_ITEMS = [
  { key: 'shelfLifeValidated', label: 'Shelf life validated', owner: 'Food technologist / Super Admin', screen: 'recipe-review' },
  { key: 'maturationValidated', label: 'Maturation period validated', owner: 'Food technologist / Super Admin', screen: 'recipe-review' },
  { key: 'evidenceRecorded', label: 'Validation evidence recorded', owner: 'Food technologist / Super Admin', screen: 'recipe-review' },
  { key: 'templateVerified', label: 'Recipe template verified', owner: 'Super Admin', screen: 'recipe-review' },
  { key: 'manufacturerAssigned', label: 'Approved manufacturer assigned', owner: 'Super Admin', screen: 'mapping' },
  { key: 'recipeApproved', label: 'Manufacturer recipe approved', owner: 'Manufacturer + Super Admin', screen: 'recipe-review' },
  { key: 'packagingCostApproved', label: 'Packaging cost approved', owner: 'Manufacturer / Super Admin', screen: 'costs' },
  { key: 'labourCostApproved', label: 'Labour cost approved', owner: 'Manufacturer / Super Admin', screen: 'costs' },
  { key: 'ingredientPricesComplete', label: 'All ingredient prices recorded', owner: 'Manufacturer (receipts / opening stock)', screen: 'opening-stock' },
  { key: 'openingStockPresent', label: 'Raw-material stock on hand for every ingredient', owner: 'Manufacturer (receipts / opening stock)', screen: 'opening-stock' },
] as const;
export type NewReadinessKey = (typeof NEW_READINESS_ITEMS)[number]['key'];

export interface NewReadinessProduct {
  productId: string;
  productName: string;
  categoryId: string;
  templateStatus: string | null;
  shelfLifeStatus: string | null;
  shelfLifeDays: number | null;
  maturationStatus: string | null;
  maturationDays: number | null;
  manufacturerName: string | null;
  manufacturerApproved: boolean;
  recipeStatus: string | null;
  ingredientsTotal: number;
  ingredientsPriced: number;
  ingredientsInStock: number;
  costInputsPending: number;
  checks: Record<NewReadinessKey, boolean>;
  missing: NewReadinessKey[];
  completionPct: number;
  readyForProduction: boolean;
}

export type NewReadinessFilter = 'all' | 'missing-validation' | 'no-manufacturer' | 'no-recipe' | 'missing-costs' | 'missing-stock' | 'ready' | 'pending-review';

export const NEW_READINESS_FILTERS: { key: NewReadinessFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'missing-validation', label: 'Shelf life / maturation missing' },
  { key: 'no-manufacturer', label: 'No manufacturer' },
  { key: 'no-recipe', label: 'No approved recipe' },
  { key: 'missing-costs', label: 'Costs missing' },
  { key: 'missing-stock', label: 'Stock / prices missing' },
  { key: 'pending-review', label: 'Awaiting approval' },
  { key: 'ready', label: 'Ready for production' },
];

export function filterReadiness(rows: NewReadinessProduct[], f: NewReadinessFilter, query = ''): NewReadinessProduct[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !r.productName.toLowerCase().includes(q)) return false;
    switch (f) {
      case 'missing-validation': return !r.checks.shelfLifeValidated || !r.checks.maturationValidated;
      case 'no-manufacturer': return !r.checks.manufacturerAssigned;
      case 'no-recipe': return !r.checks.recipeApproved;
      case 'missing-costs': return !r.checks.packagingCostApproved || !r.checks.labourCostApproved;
      case 'missing-stock': return !r.checks.ingredientPricesComplete || !r.checks.openingStockPresent;
      case 'pending-review': return r.costInputsPending > 0 || r.templateStatus === 'UNDER_REVIEW' || r.recipeStatus === 'SUBMITTED';
      case 'ready': return r.readyForProduction;
      default: return true;
    }
  });
}

/** Readable status for a value: validated number, or an explicit "Not validated" (never 0). */
export function describeDays(days: number | null, status: string | null): string {
  if (days === null || days === undefined || status !== 'VALIDATED') return 'Not validated';
  return `${days} days`;
}

export function mapReadinessProduct(raw: any): NewReadinessProduct {
  return {
    productId: raw.productId, productName: raw.productName, categoryId: raw.categoryId,
    templateStatus: raw.templateStatus ?? null, shelfLifeStatus: raw.shelfLifeStatus ?? null,
    shelfLifeDays: raw.shelfLifeDays ?? null, maturationStatus: raw.maturationStatus ?? null, maturationDays: raw.maturationDays ?? null,
    manufacturerName: raw.manufacturerName ?? null, manufacturerApproved: Boolean(raw.manufacturerApproved), recipeStatus: raw.recipeStatus ?? null,
    ingredientsTotal: Number(raw.ingredientsTotal) || 0, ingredientsPriced: Number(raw.ingredientsPriced) || 0, ingredientsInStock: Number(raw.ingredientsInStock) || 0,
    costInputsPending: Number(raw.costInputsPending) || 0,
    checks: raw.checks ?? ({} as Record<NewReadinessKey, boolean>), missing: Array.isArray(raw.missing) ? raw.missing : [],
    completionPct: Number(raw.completionPct) || 0, readyForProduction: Boolean(raw.readyForProduction),
  };
}

export type NewCostKind = 'PACKAGING' | 'LABOUR' | 'OTHER';
export type NewCostBasis = 'PER_JAR' | 'PER_KG' | 'PER_BATCH';

/** Client-side form validation mirrors the database rules (the database remains the authority). Blank never becomes 0. */
/** Number of digits after the decimal point in a plain numeric string. */
function decimalPlaces(t: string): number {
  const i = t.indexOf('.');
  return i < 0 ? 0 : t.length - i - 1;
}

export function validateCostInput(f: { amount: string; evidence: string }): { ok: true; amount: number } | { ok: false; error: string } {
  const t = f.amount.trim();
  if (t === '') return { ok: false, error: 'Enter the actual amount in rupees. Leave the cost unentered if it is not known.' };
  if (/,/.test(t)) return { ok: false, error: 'Enter the amount without commas, for example 1250.50.' };
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: 'Amount must be a number greater than zero.' };
  if (decimalPlaces(t) > 2) return { ok: false, error: 'Use at most 2 decimal places (paise).' };
  if (n >= 10000000) return { ok: false, error: 'Amount is unrealistically large.' };
  if (f.evidence.trim().length < 10) return { ok: false, error: 'Evidence (invoice, quotation or payroll reference) is required — at least 10 characters.' };
  return { ok: true, amount: n };
}

export function validateOpeningStock(f: { materialKey: string; quantity: string; unitCost: string; evidence: string; expiry: string }, today = new Date()):
  { ok: true; quantity: number; unitCost: number | null; expiry: string | null } | { ok: false; error: string } {
  if (!f.materialKey) return { ok: false, error: 'Choose the ingredient.' };
  if (/,/.test(f.quantity) || /,/.test(f.unitCost)) return { ok: false, error: 'Enter numbers without commas, for example 1250.5.' };
  const q = Number(f.quantity.trim());
  if (f.quantity.trim() === '' || !Number.isFinite(q) || q <= 0) return { ok: false, error: 'Enter the counted quantity (greater than zero).' };
  if (decimalPlaces(f.quantity.trim()) > 3) return { ok: false, error: 'Quantity can have at most 3 decimal places.' };
  if (q >= 100000000) return { ok: false, error: 'Quantity is unrealistically large. Check the number and the unit.' };
  let unitCost: number | null = null;
  if (f.unitCost.trim() !== '') {
    unitCost = Number(f.unitCost.trim());
    if (!Number.isFinite(unitCost) || unitCost <= 0) return { ok: false, error: 'Unit cost must be greater than zero, or left empty if unknown.' };
    if (decimalPlaces(f.unitCost.trim()) > 2) return { ok: false, error: 'Unit cost can have at most 2 decimal places (paise).' };
    if (unitCost >= 10000000) return { ok: false, error: 'Unit cost is unrealistically large. Check the number.' };
  }
  if (f.evidence.trim().length < 10) return { ok: false, error: 'Evidence of the physical count (count sheet reference, date, counted by) is required.' };
  let expiry: string | null = null;
  if (f.expiry.trim() !== '') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.expiry.trim()) || Number.isNaN(Date.parse(f.expiry.trim()))) return { ok: false, error: 'Expiry must be a date as YYYY-MM-DD.' };
    if (f.expiry.trim() < today.toISOString().slice(0, 10)) return { ok: false, error: 'Expired stock cannot be recorded as usable opening stock.' };
    expiry = f.expiry.trim();
  }
  return { ok: true, quantity: q, unitCost, expiry };
}

/** Per-product checklist lines for the on-screen detail and the printable checklist. */
export function checklistFor(p: NewReadinessProduct): { key: NewReadinessKey; label: string; done: boolean; owner: string; detail: string }[] {
  return NEW_READINESS_ITEMS.map((it) => {
    let detail = '';
    if (it.key === 'shelfLifeValidated') detail = describeDays(p.shelfLifeDays, p.shelfLifeStatus);
    if (it.key === 'maturationValidated') detail = describeDays(p.maturationDays, p.maturationStatus);
    if (it.key === 'manufacturerAssigned') detail = p.manufacturerName ? `${p.manufacturerName}${p.manufacturerApproved ? '' : ' (not approved)'}` : 'Unassigned';
    if (it.key === 'ingredientPricesComplete') detail = `${p.ingredientsPriced} of ${p.ingredientsTotal} ingredients priced`;
    if (it.key === 'openingStockPresent') detail = `${p.ingredientsInStock} of ${p.ingredientsTotal} ingredients in stock`;
    return { key: it.key, label: it.label, done: Boolean(p.checks[it.key]), owner: it.owner, detail };
  });
}

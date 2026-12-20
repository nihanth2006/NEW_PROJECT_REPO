// Target-margin pricing scenarios from a COMPLETE per-kg cost. If cost is unknown the scenarios are null ("PRICE DATA MISSING"), never estimated.

export interface NewMarginScenario { marginPct: number; pricePerKg: number | null; batchRevenue: number | null; batchProfit: number | null }

export function newMarginScenarios(
  cogsPerKg: number | null | undefined,
  producedKg: number | null | undefined,
  targets: number[] = [30, 40],
): NewMarginScenario[] {
  const costOk = typeof cogsPerKg === 'number' && Number.isFinite(cogsPerKg) && cogsPerKg > 0;
  const kgOk = typeof producedKg === 'number' && Number.isFinite(producedKg) && producedKg > 0;
  return targets.map((m) => {
    if (!costOk || m <= 0 || m >= 100) return { marginPct: m, pricePerKg: null, batchRevenue: null, batchProfit: null };
    const price = Math.round((cogsPerKg! / (1 - m / 100)) * 100) / 100;
    if (!kgOk) return { marginPct: m, pricePerKg: price, batchRevenue: null, batchProfit: null };
    const revenue = Math.round(price * producedKg! * 100) / 100;
    return { marginPct: m, pricePerKg: price, batchRevenue: revenue, batchProfit: Math.round((revenue - cogsPerKg! * producedKg!) * 100) / 100 };
  });
}

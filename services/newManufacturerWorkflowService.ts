import { supabase } from '@/lib/supabase';
import { fetchManufacturerAnalyticsDashboard } from './newManufacturerAnalyticsService';
import { newBatchService } from './newBatchService';
import { newPhase1InventoryService } from './newPhase1InventoryService';
import { newSupplierHubService } from './newSupplierHubService';
import { newMfgBackend } from './newMfgBackendService';
import {
  computeManufacturerWorkflowState,
  ManufacturerWorkflowOverview,
} from './newManufacturerWorkflowRules';

export {
  computeManufacturerWorkflowState,
  WORKFLOW_STEP_DEFINITIONS,
} from './newManufacturerWorkflowRules';
export type {
  ManufacturerWorkflowOverview,
  WorkflowDerivationInput,
  WorkflowStepNumber,
  WorkflowStepState,
  WorkflowStepStatus,
} from './newManufacturerWorkflowRules';

/**
 * Queries real Manufacturer procurement, inventory, verified recipes, production,
 * preservation, QA, and Explore stock tables from Supabase + backend APIs.
 */
export async function fetchManufacturerWorkflowOverview(): Promise<ManufacturerWorkflowOverview> {
  try {
    const [analyticsRes, receivingQueue, verifiedBatches, reqRes] = await Promise.all([
      fetchManufacturerAnalyticsDashboard({ preset: 'all' }).catch(() => null),
      newPhase1InventoryService.getReceivingQueue().catch(() => []),
      newBatchService.fetchAllBatches().catch(() => []),
      newSupplierHubService.getManufacturerRequirements().catch(() => null),
    ]);

    // Real figures from the new backend (no legacy tables, no invented numbers).
    const dash: Record<string, any> = await newMfgBackend.dashboard().catch(() => ({}));
    const dashBatches: Record<string, number> = dash.batches ?? {};
    const userBatches: any[] = [];
    const userPreservations: any[] = [];
    let catalogAvailableCount = 0;
    let catalogTotalCount = 0;
    if (supabase) {
      const { data: cData } = await supabase.from('customer_products').select('id, is_available, manual_out_of_stock');
      if (Array.isArray(cData) && cData.length > 0) {
        catalogTotalCount = cData.length;
        catalogAvailableCount = cData.filter((p: any) => p.is_available !== false && !p.manual_out_of_stock).length;
      }
    }

    const kpis = analyticsRes?.ok && analyticsRes.dashboard ? analyticsRes.dashboard.kpis : null;
    const rawReqs = reqRes?.ok && Array.isArray(reqRes.requirements) ? reqRes.requirements : [];
    const openReqs = rawReqs.filter((r) => r.status === 'pending').length;
    const acceptedReqs = rawReqs.filter(
      (r) => r.status === 'confirmed' || r.status === 'fulfilled'
    ).length;

    const awaitingReceivingCount = receivingQueue.filter(
      (o) => o.canInspectAndReceive || o.canConfirmArrival || o.canConfirmPo
    ).length;
    const receivedOrdersCount = receivingQueue.filter((o) => {
      const st = String(o.status || '').toUpperCase();
      return st === 'RECEIVED' || st === 'COMPLETED' || Number(o.acceptedQuantity ?? 0) > 0;
    }).length;

    const activeBatchesCount = Number(dashBatches.IN_PRODUCTION ?? 0);
    const preservingCount = Number(dashBatches.MATURING ?? 0);
    const readyForQaCount = Number(dash.qcPending ?? 0);
    const releasedCount = Number(dashBatches.QC_APPROVED ?? 0);
    const completedBatchesCount = readyForQaCount + releasedCount + Number(dashBatches.QC_REJECTED ?? 0);
    const plannedKg = 0;
    const actualKg = 0;
    const finishedSaleableJars = Number(dash.sellableJars ?? 0);

    const rawAvailableKg = kpis?.rawInventory.availableKg ?? 0;
    const rawReservedKg = kpis?.rawInventory.reservedKg ?? 0;
    const rawTotalAcceptedKg = kpis?.rawInventory.totalAcceptedKg ?? 0;
    const rawLotsCount =
      analyticsRes?.ok && analyticsRes.dashboard
        ? analyticsRes.dashboard.rawInventory.rows.length
        : 0;
    const finishedSaleableKg = kpis?.finishedGoods.saleableStockKg ?? 0;

    return computeManufacturerWorkflowState(
      {
        openRequirementsCount: openReqs,
        acceptedRequirementsCount: acceptedReqs,
        totalPurchaseOrdersCount: Math.max(
          receivingQueue.filter((o) => o.hasPurchaseOrder).length,
          kpis?.procurement.activeOrderCount ?? 0
        ),
        awaitingReceivingCount,
        receivedOrdersCount,
        rawAvailableKg,
        rawReservedKg,
        rawTotalAcceptedKg,
        rawLotsCount,
        lowStockIngredientCount: kpis?.rawInventory.lowStockIngredientCount ?? 0,
        verifiedBatchesCount: verifiedBatches.length,
        activeProductionBatchesCount: activeBatchesCount,
        completedProductionBatchesCount: completedBatchesCount,
        preservingBatchesCount: preservingCount,
        readyForQaCount,
        releasedBatchesCount: releasedCount,
        finishedSaleableJars,
        finishedSaleableKg,
        availableCatalogProductsCount:
          kpis?.finishedGoods != null
            ? Math.max(0, kpis.finishedGoods.totalCatalogProducts - kpis.finishedGoods.outOfStockProductCount)
            : catalogAvailableCount,
        totalCatalogProductsCount: kpis?.finishedGoods.totalCatalogProducts ?? catalogTotalCount,
        actualProductionOutputKg: kpis?.production.actualProductionOutputKg ?? actualKg,
        plannedProductionKg: kpis?.production.plannedProductionKg ?? plannedKg,
      },
      'supabase'
    );
  } catch {
    return computeManufacturerWorkflowState(
      {
        openRequirementsCount: 0,
        acceptedRequirementsCount: 0,
        totalPurchaseOrdersCount: 0,
        awaitingReceivingCount: 0,
        receivedOrdersCount: 0,
        rawAvailableKg: 0,
        rawReservedKg: 0,
        rawTotalAcceptedKg: 0,
        rawLotsCount: 0,
        lowStockIngredientCount: 0,
        verifiedBatchesCount: 0,
        activeProductionBatchesCount: 0,
        completedProductionBatchesCount: 0,
        preservingBatchesCount: 0,
        readyForQaCount: 0,
        releasedBatchesCount: 0,
        finishedSaleableJars: 0,
        finishedSaleableKg: 0,
        availableCatalogProductsCount: 0,
        totalCatalogProductsCount: 56,
        actualProductionOutputKg: 0,
        plannedProductionKg: 0,
      },
      'fallback'
    );
  }
}

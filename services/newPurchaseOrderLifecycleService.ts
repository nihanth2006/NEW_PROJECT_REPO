import { supabase } from '@/lib/supabase';

export interface PoLifecycleStage {
  id: string;
  title: string;
  description: string;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'REJECTED' | 'ON_HOLD';
  quantityLabel?: string;
  timestamp?: string;
  referenceId?: string;
  actionLabel?: string;
  actionRoute?: string;
}

export interface PoLifecycleDetails {
  po: any;
  stages: PoLifecycleStage[];
  requirement?: any;
  receipts: any[];
  inventoryLots: any[];
  productionBatches: any[];
  finishedLots: any[];
}

export const newPurchaseOrderLifecycleService = {
  async getPoLifecycle(poId: string): Promise<PoLifecycleDetails | null> {
    if (!supabase) return null;
    try {
      const { data: userRes } = await supabase.auth.getUser();
      const callerId = userRes.user?.id;
      if (!callerId) return null;

      // 1. Fetch Purchase Order strictly scoped to participant
      const { data: poRow, error: poErr } = await supabase
        .from('new_purchase_orders')
        .select('*')
        .eq('id', poId)
        .maybeSingle();

      if (poErr || !poRow) return null;
      if (
        String(poRow.manufacturer_user_id) !== callerId &&
        String(poRow.supplier_user_id ?? '') !== callerId
      ) {
        return null;
      }

      const ingredientName = String(poRow.material_name ?? 'Raw Material');
      const orderedQty = Number(poRow.quantity ?? 0);
      const poReceivedQty = Number(poRow.received_quantity ?? 0);
      const poAcceptedQty = Number(poRow.accepted_quantity ?? 0);
      const poRejectedQty = Number(poRow.rejected_quantity ?? 0);

      const po: any = {
        id: poRow.id,
        ownerId: poRow.manufacturer_user_id,
        fpoId: poRow.supplier_user_id,
        fpoName: poRow.supplier_name || '',
        requestId: poRow.requirement_id ?? undefined,
        manufacturerName: poRow.manufacturer_name || '',
        address: poRow.delivery_location || '',
        createdDate: poRow.created_at ? poRow.created_at.slice(0, 10) : new Date().toISOString().slice(0, 10),
        deliveryBy: poRow.expected_delivery_date || '',
        ingredientName,
        grade: poRow.quality_grade || '',
        lotId: poRow.po_number || '',
        quantityKg: orderedQty,
        unit: poRow.unit || 'kg',
        pricePerKg: Number(poRow.price_per_unit ?? 0),
        deliveryCharge: 0,
        totalValue: Number(poRow.total_amount ?? 0),
        paymentTerms: poRow.payment_terms || '',
        paymentStatus: poRow.payment_status || '',
        paidAt: poRow.paid_at || null,
        poNumber: poRow.po_number || '',
        conversationId: poRow.conversation_id ?? null,
        creditDays: poRow.credit_days ?? null,
        status: poRow.status,
        image: '',
        receivedQuantity: poReceivedQty,
        acceptedQuantity: poAcceptedQty,
        rejectedQuantity: poRejectedQty,
        materialReceivingStatus: poRow.status ?? 'Awaiting Inspection',
        storageLocation: '',
        supplierLotNumber: undefined,
        expiryDate: undefined,
        receivedBy: undefined,
      };

      // 2. Fetch linked requirement if request_id exists
      let requirement: any = null;
      if (po.requestId) {
        const { data: reqData } = await supabase
          .from('new_manufacturer_requirements')
          .select('*')
          .eq('id', po.requestId)
          .maybeSingle();
        requirement = reqData;
      }

      // 3. Fetch Material Receipts for this PO
      const { data: receipts } = await supabase
        .from('new_material_receipts')
        .select('*')
        .eq('purchase_order_id', poId)
        .eq('manufacturer_user_id', po.ownerId);

      const receiptList = receipts ?? [];
      const totalAccepted = Math.max(
        poAcceptedQty,
        receiptList.reduce((acc, r) => acc + Number(r.accepted_quantity || 0), 0)
      );
      const totalReceived = Math.max(
        poReceivedQty,
        receiptList.reduce((acc, r) => acc + Number(r.delivered_quantity || 0), 0)
      );

      // 4. Fetch Raw Material Inventory Lots scoped strictly to owner
      const { data: invLots } = await supabase
        .from('new_raw_material_lots')
        .select('*')
        .eq('manufacturer_user_id', po.ownerId)
        .ilike('material_name', ingredientName);

      const inventoryLotList = invLots ?? [];
      const hasAcceptedInventory = totalAccepted > 0 || inventoryLotList.length > 0;

      // 5. Fetch Production Batches & Preservation scoped strictly to owner_id
      const [batchesRes, presRes, finLotsRes] = await Promise.all([
        supabase.from('new_production_batches').select('*').eq('manufacturer_user_id', po.ownerId),
        supabase.from('new_batch_preservation').select('*').eq('manufacturer_user_id', po.ownerId),
        supabase.from('new_finished_batch_stock').select('*').eq('manufacturer_user_id', po.ownerId),
      ]);

      const batchList = batchesRes.data ?? [];
      const presList = presRes.data ?? [];
      const finishedLotList = finLotsRes.data ?? [];

      // The new_* batch tables have no link to the purchase order, so a batch is
      // matched to this material only by product name (no allocation table exists).
      const matchingBatch = batchList.find((b: any) =>
        String(b.product_name || '').toLowerCase().includes(ingredientName.toLowerCase())
      );
      const matchingPres = matchingBatch
        ? presList.find((p: any) => String(p.batch_id) === String(matchingBatch.id))
        : undefined;
      const matchingFinished = matchingBatch
        ? finishedLotList.find((f: any) => String(f.batch_id) === String(matchingBatch.id))
        : undefined;

      const poStatusUpper = String(po.status || '').toUpperCase();
      const dispatchedDone = ['DISPATCHED', 'IN_TRANSIT', 'DELIVERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'COMPLETED'].includes(poStatusUpper);

      // 7. Construct 8 Continuous Workflow Stages with accurate routes
      const stages: PoLifecycleStage[] = [
        {
          id: 'dispatch',
          title: '1. Supplier Dispatch Tracking',
          description: dispatchedDone
            ? `Supplier dispatched shipment (Status: ${poStatusUpper}).`
            : poStatusUpper === 'CANCELLED'
              ? 'Purchase order cancelled. Nothing will be dispatched.'
              : poStatusUpper === 'AWAITING_PAYMENT'
                ? 'Awaiting payment (or supplier credit terms) before the supplier prepares the order.'
                : 'Purchase order confirmed. Awaiting supplier dispatch.',
          status: dispatchedDone ? 'COMPLETED' : poStatusUpper === 'CANCELLED' ? 'REJECTED' : poStatusUpper === 'AWAITING_PAYMENT' ? 'ON_HOLD' : 'IN_PROGRESS',
          quantityLabel: `${po.quantityKg} ${po.unit}`,
          timestamp: po.createdDate,
          referenceId: po.id,
          actionLabel: 'View Purchase Orders',
          actionRoute: '/manufacturer/newPurchaseOrders',
        },
        {
          id: 'receiving',
          title: '2. Material Receiving & Inspection',
          description:
            totalReceived > 0
              ? `Delivered ${totalReceived} ${po.unit} (${totalAccepted} accepted, ${po.rejectedQuantity} rejected).`
              : poStatusUpper === 'DELIVERED'
              ? 'Shipment delivered. Ready for physical receiving & inspection.'
              : 'Awaiting physical delivery before warehouse inspection.',
          status:
            poStatusUpper === 'RECEIVED' || poStatusUpper === 'COMPLETED'
              ? 'COMPLETED'
              : totalReceived > 0 || poStatusUpper === 'DELIVERED'
              ? 'IN_PROGRESS'
              : 'PENDING',
          quantityLabel: `Accepted: ${totalAccepted} / ${po.quantityKg} ${po.unit}`,
          timestamp: receiptList[0]?.created_at ? receiptList[0].created_at.slice(0, 10) : undefined,
          referenceId: receiptList[0]?.id || po.id,
          actionLabel: 'Inspect & Receive',
          actionRoute: `/manufacturer/newMaterialReceiving?poId=${poId}`,
        },
        {
          id: 'inventory',
          title: '3. Raw Material Inventory Ledger',
          description: hasAcceptedInventory
            ? `Accepted physical quantity posted to raw material stock ledger.`
            : 'Requires accepted material inspection receipt before posting to inventory.',
          status: hasAcceptedInventory ? 'COMPLETED' : 'PENDING',
          quantityLabel: `${totalAccepted} ${po.unit} Available`,
          referenceId: inventoryLotList[0]?.lot_code || 'LEDGER-PENDING',
          actionLabel: 'View Raw Inventory',
          actionRoute: '/manufacturer/newRawMaterialInventory',
        },
        {
          id: 'ready_prepare',
          title: '4. Select Pickle Recipe',
          description: hasAcceptedInventory
            ? 'Accepted raw material is available in stock for recipe selection.'
            : 'Pending sufficient accepted raw material inventory.',
          status: hasAcceptedInventory ? 'COMPLETED' : 'PENDING',
          quantityLabel: `56 Pickle Recipes`,
          actionLabel: 'Select Recipe',
          actionRoute: '/manufacturer/newRecipeManagement',
        },
        {
          id: 'production',
          title: '5. Production & Verification',
          description: matchingBatch
            ? `Production batch ${matchingBatch.id} (${matchingBatch.status}).`
            : 'Verify recipe ingredients against stock and initiate production batch.',
          status: matchingBatch
            ? matchingBatch.status === 'QC_APPROVED'
              ? 'COMPLETED'
              : 'IN_PROGRESS'
            : 'PENDING',
          quantityLabel: matchingBatch
            ? `Batch Qty: ${matchingBatch.produced_kg || matchingBatch.planned_output_kg} kg`
            : 'Verification Gate',
          timestamp: matchingBatch?.created_at?.slice(0, 10),
          referenceId: matchingBatch?.id,
          actionLabel: 'Production Batches',
          actionRoute: '/manufacturer/newProductionManagement',
        },
        {
          id: 'preservation',
          title: '6. Preservation & Maturation',
          description: matchingPres
            ? `Preservation status: ${matchingPres.status}.`
            : 'Awaiting completed production batch transfer to maturation.',
          status: matchingPres
            ? matchingPres.status === 'MATURATION_COMPLETE'
              ? 'COMPLETED'
              : 'IN_PROGRESS'
            : 'PENDING',
          quantityLabel: matchingPres ? 'Maturation in progress' : 'Traditional Maturation',
          referenceId: matchingPres?.id,
          actionLabel: 'View Preservation',
          actionRoute: '/manufacturer/newPreservationManagement',
        },
        {
          id: 'qa_finished',
          title: '7. Quality Check & Finished Stock',
          description: matchingFinished
            ? `Quality inspection passed. Batch ${matchingFinished.batch_code} is in finished stock.`
            : 'Pending QA maturation inspection and approval.',
          status: matchingFinished ? 'COMPLETED' : 'PENDING',
          quantityLabel: matchingFinished ? `${matchingFinished.jars_total} jars approved` : 'Awaiting QA',
          referenceId: matchingFinished?.id,
          actionLabel: 'Quality & Finished Stock',
          actionRoute: '/manufacturer/newQualityFinishedStock',
        },
        {
          id: 'customer_stock',
          title: '8. Customer Explore Stock Update',
          // The new_* schema does not record shop publication, so this stage stays PENDING until it does.
          description: 'Shop publication status is not tracked by the current backend.',
          status: 'PENDING',
          quantityLabel: 'Live Customer Shop',
          actionLabel: 'Customer Explore Stock',
          actionRoute: '/manufacturer/newCustomerExploreStock',
        },
      ];

      return {
        po,
        stages,
        requirement,
        receipts: receiptList,
        inventoryLots: inventoryLotList,
        productionBatches: batchList,
        finishedLots: finishedLotList,
      };
    } catch {
      return null;
    }
  },
};

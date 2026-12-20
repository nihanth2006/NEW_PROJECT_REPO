import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { EmptyState } from '@/components/common/EmptyState';
import {
  OpsCard, OpsChips, OpsCode, OpsError, OpsMuted, OpsRow, OpsScreen, OpsTitle, dateOnly, inr, opsStyles,
} from '@/components/common/newSupplierOpsUi';
import { View } from 'react-native';
import { useAppStore } from '@/store/useAppStore';
import { newSupplierOpsService, type SupplierPo, type SupplierShipment } from '@/services/newSupplierOpsService';
import { classifySupplierOrder, type SupplierOrderBucket } from '@/services/newSupplierOpsRules';
import { subscribeSupplierChanges, type SupplierRealtimeStatus } from '@/services/newSupplierRealtimeService';

type Tab = 'NEW' | 'CONFIRMED' | 'PREPARING' | 'COMPLETED';

/** Supplier Orders: purchase orders from manufacturers, read from Supabase only. No mock rows, no local fallback. */
export default function SupplierOrdersScreen() {
  const router = useRouter();
  const showToast = useAppStore((s) => s.showToast);
  const [tab, setTab] = useState<Tab>('NEW');
  const [pos, setPos] = useState<SupplierPo[]>([]);
  const [shipments, setShipments] = useState<SupplierShipment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [p, s] = await Promise.all([newSupplierOpsService.listPurchaseOrders(), newSupplierOpsService.listShipments()]);
    if (!p.ok) setError(p.error); else { setError(null); setPos(p.data); }
    if (s.ok) setShipments(s.data);
    setLoading(false);
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  // Live updates for this supplier's own purchase orders and offers. Cleaned up on unmount.
  const supplierUserId = useAppStore((s) => s.customerUser?.id);
  const [realtimeStatus, setRealtimeStatus] = useState<SupplierRealtimeStatus | null>(null);
  useEffect(() => {
    const unsubscribe = subscribeSupplierChanges(
      supplierUserId,
      (source) => { if (source === 'orders' || source === 'offers') void load(); },
      (status) => setRealtimeStatus(status)
    );
    return unsubscribe;
  }, [supplierUserId, load]);

  const bucketed = useMemo(() => {
    const map: Record<SupplierOrderBucket, SupplierPo[]> = { NEW: [], CONFIRMED: [], PREPARING: [], COMPLETED: [], CANCELLED: [] };
    for (const po of pos) {
      map[classifySupplierOrder(po, shipments.filter((x) => x.purchaseOrderId === po.id))].push(po);
    }
    return map;
  }, [pos, shipments]);

  const accept = async (po: SupplierPo) => {
    setBusyId(po.id);
    const r = await newSupplierOpsService.confirmPurchaseOrder(po.id);
    setBusyId(null);
    if (!r.ok) showToast(r.error); else { showToast(`${po.poNumber} accepted.`); await load(); }
  };

  const list = bucketed[tab];
  const tabs: { key: Tab; label: string }[] = (['NEW', 'CONFIRMED', 'PREPARING', 'COMPLETED'] as Tab[]).map((k) => ({ key: k, label: `${k[0]}${k.slice(1).toLowerCase()} (${bucketed[k].length})` }));

  return (
    <OpsScreen title="Orders" showBack={false} refreshing={loading} onRefresh={load} bottomPad={116}>
      <OpsChips options={tabs} value={tab} onChange={setTab} />
      {error ? <OpsError message={error} onRetry={load} /> : null}
      {realtimeStatus === 'CHANNEL_ERROR' || realtimeStatus === 'TIMED_OUT' ? (
        <OpsError message="Live updates are disconnected. Your orders still load when you reopen this tab." onRetry={load} />
      ) : null}
      {!error && !loading && list.length === 0 ? (
        <EmptyState icon="clipboard-outline" title={`No ${tab.toLowerCase()} orders`} description={tab === 'NEW' ? 'Purchase orders created from accepted quotations will appear here.' : 'Orders move here as you progress them.'} />
      ) : null}
      {list.map((po) => {
        const ships = shipments.filter((x) => x.purchaseOrderId === po.id && x.stage !== 'CANCELLED');
        const awaiting = po.status === 'AWAITING_PAYMENT';
        return (
          <OpsCard key={po.id} onPress={() => router.push({ pathname: '/supplier/order/[id]', params: { id: po.id } } as any)}>
            <View style={opsStyles.rowGap}>
              <View style={{ flex: 1 }}><OpsCode>{po.poNumber} · {po.manufacturerName || 'Manufacturer'}</OpsCode></View>
              <StatusBadge label={awaiting ? 'Awaiting payment' : po.status.replace(/_/g, ' ')} tone={awaiting ? 'amber' : po.status === 'CANCELLED' ? 'red' : 'green'} />
            </View>
            <OpsTitle>{po.materialName} · {po.quantity} {po.unit}</OpsTitle>
            <OpsRow label="Final agreed price" value={`${inr(po.pricePerUnit)} / ${po.unit}`} />
            <OpsRow label="Total" value={inr(po.totalAmount)} />
            <OpsRow label="Payment" value={`${po.paymentStatus}${po.paymentTerms === 'CREDIT' ? ' (credit terms)' : ''}`} />
            <OpsRow label="Delivery date" value={dateOnly(po.expectedDeliveryDate)} />
            {ships.length > 0 ? <OpsMuted>{ships.length} shipment(s): {ships.map((x) => x.stage.replace(/_/g, ' ').toLowerCase()).join(', ')}</OpsMuted> : null}
            {tab === 'NEW' && po.status === 'CONFIRMED' ? (
              <Button title="Accept order" compact loading={busyId === po.id} onPress={() => accept(po)} />
            ) : null}
            {tab === 'NEW' && awaiting ? <OpsMuted>Waiting for the manufacturer to pay, or open the order to offer credit terms.</OpsMuted> : null}
          </OpsCard>
        );
      })}
    </OpsScreen>
  );
}

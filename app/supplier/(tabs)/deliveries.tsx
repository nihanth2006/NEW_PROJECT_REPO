import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { View } from 'react-native';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { EmptyState } from '@/components/common/EmptyState';
import {
  OpsCard, OpsCode, OpsError, OpsH, OpsMuted, OpsRow, OpsScreen, OpsTitle, dateOnly, opsStyles,
} from '@/components/common/newSupplierOpsUi';
import { newSupplierOpsService, type GodownInventoryRow, type SupplierPo, type SupplierShipment } from '@/services/newSupplierOpsService';
import { SHIPMENT_STAGE_LABEL, remainingToShip } from '@/services/newSupplierOpsRules';
import { subscribeSupplierChanges, type SupplierRealtimeStatus } from '@/services/newSupplierRealtimeService';
import { useAppStore } from '@/store/useAppStore';

/** Supplier Deliveries: real shipments (PREPARING to DELIVERED) plus accepted orders that still need a shipment. */
export default function SupplierDeliveriesScreen() {
  const router = useRouter();
  const [pos, setPos] = useState<SupplierPo[]>([]);
  const [ships, setShips] = useState<SupplierShipment[]>([]);
  const [godowns, setGodowns] = useState<GodownInventoryRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const [p, s, g] = await Promise.all([newSupplierOpsService.listPurchaseOrders(), newSupplierOpsService.listShipments(), newSupplierOpsService.listGodownInventory()]);
    if (p.ok) setPos(p.data);
    if (s.ok) setShips(s.data);
    if (g.ok) setGodowns(g.data);
    // Report the first failure instead of showing a partial list as if it were complete.
    const failed = [p, s, g].find((r) => !r.ok) as { ok: false; error: string } | undefined;
    setError(failed ? failed.error : null);
    setLoading(false);
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const supplierUserId = useAppStore((st) => st.customerUser?.id);
  const [realtimeStatus, setRealtimeStatus] = useState<SupplierRealtimeStatus | null>(null);
  useEffect(() => {
    if (!supplierUserId) return undefined;
    return subscribeSupplierChanges(supplierUserId, () => { void load(); }, setRealtimeStatus, ['shipments', 'orders']);
  }, [supplierUserId, load]);

  const poById = useMemo(() => new Map(pos.map((p) => [p.id, p])), [pos]);
  const gName = (id: string | null) => godowns.find((g) => g.godown_id === id)?.godown_name ?? '';
  const preparing = ships.filter((s) => ['PREPARING', 'ORDER_PREPARED', 'PACKAGING_COMPLETED', 'READY_FOR_DISPATCH'].includes(s.stage));
  const transit = ships.filter((s) => ['DISPATCHED', 'IN_TRANSIT', 'REACHED_DESTINATION'].includes(s.stage));
  const delivered = ships.filter((s) => s.stage === 'DELIVERED');
  const needShipment = pos.filter((p) => p.supplierConfirmedAt && ['CONFIRMED', 'PARTIALLY_RECEIVED', 'DISPATCHED'].includes(p.status)
    && remainingToShip(p.quantity, ships.filter((s) => s.purchaseOrderId === p.id)) > 0);

  const card = (s: SupplierShipment) => {
    const po = poById.get(s.purchaseOrderId);
    return (
      <OpsCard key={s.id}>
        <View style={opsStyles.rowGap}>
          <View style={{ flex: 1 }}><OpsCode>{s.shipmentRef} · {po?.poNumber ?? ''}</OpsCode></View>
          <StatusBadge label={SHIPMENT_STAGE_LABEL[s.stage]} tone={s.stage === 'DELIVERED' ? 'green' : s.stage === 'CANCELLED' ? 'red' : 'blue'} />
        </View>
        <OpsTitle>{s.materialName} · {s.quantity} {s.unit}</OpsTitle>
        <OpsRow label="Manufacturer" value={po?.manufacturerName} />
        <OpsRow label="Dispatch godown" value={gName(s.godownId)} />
        <OpsRow label="Delivery address" value={po?.deliveryLocation} />
        <OpsRow label="Delivery date" value={dateOnly(po?.expectedDeliveryDate)} />
        <OpsRow label="Expected arrival" value={dateOnly(s.expectedArrival)} />
        <OpsRow label="Tracking" value={[s.transporterName, s.vehicleNumber, s.trackingReference].filter(Boolean).join(' · ')} />
        <Button title={s.stage === 'DELIVERED' ? 'View delivery' : 'Manage delivery'} compact variant="secondary"
          onPress={() => router.push({ pathname: '/supplier/newManageDelivery', params: { shipmentId: s.id } } as any)} />
      </OpsCard>
    );
  };
  const group = (title: string, list: SupplierShipment[], empty: string) => (
    <>
      <OpsH>{title} ({list.length})</OpsH>
      {list.length === 0 ? <OpsMuted>{empty}</OpsMuted> : list.map(card)}
    </>
  );

  const nothing = !loading && !error && ships.length === 0 && needShipment.length === 0;
  return (
    <OpsScreen title="Deliveries" showBack={false} refreshing={loading} onRefresh={load} bottomPad={116}>
      {error ? <OpsError message={error} onRetry={load} /> : null}
      {realtimeStatus === 'CHANNEL_ERROR' || realtimeStatus === 'TIMED_OUT'
        ? <OpsError message="Live updates are disconnected. Shipments still load when you reopen this tab." onRetry={load} /> : null}
      {nothing ? <EmptyState icon="car-outline" title="No deliveries yet" description="Accept a purchase order under Orders, then start preparing a shipment." /> : null}
      {needShipment.length > 0 ? (
        <>
          <OpsH>Accepted orders to ship ({needShipment.length})</OpsH>
          {needShipment.map((p) => (
            <OpsCard key={p.id} onPress={() => router.push({ pathname: '/supplier/order/[id]', params: { id: p.id } } as any)}>
              <OpsCode>{p.poNumber} · {p.manufacturerName}</OpsCode>
              <OpsTitle>{p.materialName} · {remainingToShip(p.quantity, ships.filter((s) => s.purchaseOrderId === p.id))} {p.unit} left to ship</OpsTitle>
              <OpsMuted>Tap to start preparation</OpsMuted>
            </OpsCard>
          ))}
        </>
      ) : null}
      {ships.length > 0 ? (
        <>
          {group('Preparing', preparing, 'Nothing being prepared.')}
          {group('In transit', transit, 'Nothing in transit.')}
          {group('Delivered', delivered, 'No completed deliveries yet.')}
        </>
      ) : null}
    </OpsScreen>
  );
}

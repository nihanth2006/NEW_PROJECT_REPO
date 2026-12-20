import React, { useCallback, useState } from 'react';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Linking, View } from 'react-native';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { Input } from '@/components/common/Input';
import {
  OpsCard, OpsCode, OpsError, OpsH, OpsMuted, OpsRow, OpsScreen, OpsTitle, dateOnly, dateTime, opsStyles,
} from '@/components/common/newSupplierOpsUi';
import { useAppStore } from '@/store/useAppStore';
import { newSupplierOpsService, type SupplierShipment, type ShipmentHistoryRow } from '@/services/newSupplierOpsService';
import { pickChatAttachment } from '@/services/newChatFilePicker';
import {
  SHIPMENT_STAGES, SHIPMENT_STAGE_LABEL, canCancelShipment, nextShipmentStage, validateStageDetails,
} from '@/services/newSupplierOpsRules';

/** Manage Delivery: moves one shipment through PREPARING -> ... -> DELIVERED, one valid stage at a time (enforced server-side). */
export default function NewManageDelivery() {
  const { shipmentId } = useLocalSearchParams<{ shipmentId: string }>();
  const showToast = useAppStore((s) => s.showToast);
  const [sh, setSh] = useState<SupplierShipment | null>(null);
  const [history, setHistory] = useState<ShipmentHistoryRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ transporter: '', vehicle: '', tracking: '', expected: '', prepared: '', packaging: '', remarks: '' });
  const [proofPath, setProofPath] = useState<string | null>(null);
  const [proofName, setProofName] = useState('');

  const load = useCallback(async () => {
    const r = await newSupplierOpsService.getShipment(String(shipmentId));
    if (!r.ok) { setError(r.error); return; }
    setError(null); setSh(r.data.shipment); setHistory(r.data.history);
    const s = r.data.shipment;
    setF((p) => ({ ...p, transporter: s.transporterName, vehicle: s.vehicleNumber, tracking: s.trackingReference, expected: s.expectedArrival ?? '',
      prepared: s.preparedQuantity == null ? '' : String(s.preparedQuantity), packaging: s.packagingDetails }));
  }, [shipmentId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (error) return <OpsScreen title="Manage delivery"><OpsError message={error} onRetry={load} /></OpsScreen>;
  if (!sh) return <OpsScreen title="Manage delivery"><OpsMuted>Loading…</OpsMuted></OpsScreen>;

  const next = nextShipmentStage(sh.stage);
  const final = sh.stage === 'DELIVERED' || sh.stage === 'CANCELLED';
  const idx = SHIPMENT_STAGES.indexOf(sh.stage as any);

  const attach = async () => {
    const picked = await pickChatAttachment('any');
    if (!picked.ok || !picked.file) { if (!picked.cancelled) showToast(picked.error ?? 'Could not read that file.'); return; }
    setBusy(true);
    const up = await newSupplierOpsService.uploadShipmentProof(sh.id, picked.file);
    setBusy(false);
    if (!up.ok) { showToast(up.error); return; }
    setProofPath(up.data); setProofName(picked.file.fileName);
    showToast('Proof attached. It is saved when you update the stage.');
  };

  const advance = async () => {
    if (!next) return;
    const err = validateStageDetails(next, {
      transporterName: f.transporter, vehicleNumber: f.vehicle, trackingReference: f.tracking, preparedQuantity: f.prepared,
      shipmentQuantity: sh.quantity, proofPath, existingProofOfDelivery: sh.proofOfDeliveryPath,
    });
    if (err) { showToast(err); return; }
    setBusy(true);
    const r = await newSupplierOpsService.advanceShipment(sh.id, next, {
      transporter_name: f.transporter, vehicle_number: f.vehicle, tracking_reference: f.tracking,
      expected_arrival: f.expected || undefined, prepared_quantity: f.prepared || undefined, packaging_details: f.packaging,
      remarks: f.remarks, proof_path: proofPath ?? undefined,
    });
    setBusy(false);
    if (!r.ok) { showToast(r.error); return; }
    setProofPath(null); setProofName(''); setF((p) => ({ ...p, remarks: '' }));
    showToast(`Shipment is now ${SHIPMENT_STAGE_LABEL[r.data.stage]}. The manufacturer has been notified.`);
    await load();
  };

  const cancel = async () => {
    setBusy(true);
    const r = await newSupplierOpsService.advanceShipment(sh.id, 'CANCELLED', { remarks: f.remarks });
    setBusy(false);
    if (!r.ok) showToast(r.error); else { showToast('Shipment cancelled.'); await load(); }
  };

  const openProof = async (path: string | null) => {
    if (!path) return;
    const url = await newSupplierOpsService.signedProofUrl(path);
    if (url) void Linking.openURL(url); else showToast('Could not open the file.');
  };

  return (
    <OpsScreen title="Manage delivery">
      <OpsCard>
        <View style={opsStyles.rowGap}>
          <View style={{ flex: 1 }}><OpsCode>{sh.shipmentRef}</OpsCode></View>
          <StatusBadge label={SHIPMENT_STAGE_LABEL[sh.stage]} tone={sh.stage === 'DELIVERED' ? 'green' : sh.stage === 'CANCELLED' ? 'red' : 'blue'} />
        </View>
        <OpsTitle>{sh.materialName} · {sh.quantity} {sh.unit}</OpsTitle>
        <OpsRow label="Transporter" value={sh.transporterName} />
        <OpsRow label="Vehicle" value={sh.vehicleNumber} />
        <OpsRow label="Tracking reference" value={sh.trackingReference} />
        <OpsRow label="Dispatch date" value={dateOnly(sh.dispatchDate)} />
        <OpsRow label="Expected arrival" value={dateOnly(sh.expectedArrival)} />
        {sh.proofOfDispatchPath ? <Button title="View proof of dispatch" variant="secondary" compact onPress={() => openProof(sh.proofOfDispatchPath)} /> : null}
        {sh.proofOfDeliveryPath ? <Button title="View proof of delivery" variant="secondary" compact onPress={() => openProof(sh.proofOfDeliveryPath)} /> : null}
      </OpsCard>

      <OpsH>Progress</OpsH>
      <OpsCard>
        {SHIPMENT_STAGES.map((st, i) => (
          <OpsMuted key={st}>{i <= idx ? '●' : '○'} {SHIPMENT_STAGE_LABEL[st]}{i === idx ? '  (current)' : ''}</OpsMuted>
        ))}
        <OpsMuted>Delivered by the supplier does not mean accepted: the manufacturer inspects and records the accepted quantity.</OpsMuted>
      </OpsCard>

      {!final && next ? (
        <OpsCard>
          <OpsTitle>Next: {SHIPMENT_STAGE_LABEL[next]}</OpsTitle>
          {(next === 'DISPATCHED' || sh.stage === 'DISPATCHED' || sh.stage === 'IN_TRANSIT') ? (
            <>
              <Input label="Transporter name" value={f.transporter} onChangeText={(v) => setF({ ...f, transporter: v })} />
              <Input label="Vehicle number" value={f.vehicle} autoCapitalize="characters" onChangeText={(v) => setF({ ...f, vehicle: v })} />
              <Input label="Tracking reference / LR number" value={f.tracking} onChangeText={(v) => setF({ ...f, tracking: v })} />
              <Input label="Expected arrival (YYYY-MM-DD)" value={f.expected} onChangeText={(v) => setF({ ...f, expected: v })} />
            </>
          ) : null}
          {next === 'ORDER_PREPARED' ? <Input label={`Prepared quantity (${sh.unit})`} keyboardType="decimal-pad" value={f.prepared} onChangeText={(v) => setF({ ...f, prepared: v })} /> : null}
          {next === 'PACKAGING_COMPLETED' ? <Input label="Packaging details" value={f.packaging} multiline onChangeText={(v) => setF({ ...f, packaging: v })} /> : null}
          <Input label="Remarks (optional)" value={f.remarks} multiline onChangeText={(v) => setF({ ...f, remarks: v })} />
          {['ORDER_PREPARED', 'PACKAGING_COMPLETED', 'DISPATCHED', 'DELIVERED'].includes(next) ? (
            <>
              <Button title={proofName ? `Attached: ${proofName}` : next === 'DELIVERED' ? 'Attach proof of delivery (required)' : next === 'DISPATCHED' ? 'Attach proof of dispatch' : 'Attach photo'} variant="secondary" compact loading={busy} onPress={attach} />
              <OpsMuted>Images (JPG, PNG, WEBP) or PDF.</OpsMuted>
            </>
          ) : null}
          <Button title={`Mark ${SHIPMENT_STAGE_LABEL[next].toLowerCase()}`} loading={busy} onPress={advance} />
          {canCancelShipment(sh.stage) ? <Button title="Cancel shipment" variant="danger" compact loading={busy} onPress={cancel} /> : null}
        </OpsCard>
      ) : null}

      <OpsH>History</OpsH>
      {history.map((h) => (
        <OpsMuted key={h.id}>{dateTime(h.createdAt)} · {SHIPMENT_STAGE_LABEL[h.toStage as keyof typeof SHIPMENT_STAGE_LABEL] ?? h.toStage}{h.note ? ` · ${h.note}` : ''}</OpsMuted>
      ))}
    </OpsScreen>
  );
}

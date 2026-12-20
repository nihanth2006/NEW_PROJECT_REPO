import React, { useCallback, useState } from 'react';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Image, Pressable, View } from 'react-native';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { Input } from '@/components/common/Input';
import { OpsCard, OpsChips, OpsCode, OpsError, OpsH, OpsMuted, OpsRow, OpsScreen, OpsTitle, dateTime, opsStyles } from '@/components/common/newSupplierOpsUi';
import { useAppStore } from '@/store/useAppStore';
import { GODOWN_PHOTO_LIMIT, newSupplierOpsService, type GodownInventoryRow } from '@/services/newSupplierOpsService';
import { newSupplierHubService } from '@/services/newSupplierHubService';
import { validateTransferInput } from '@/services/newSupplierOpsRules';

type Tab = 'STOCK' | 'LEDGER' | 'DETAILS';

/** Godown detail: godown-wise inventory, stock movement ledger, transfers to another godown, and profile editing. */
export default function NewGodownDetail() {
  const { godownId } = useLocalSearchParams<{ godownId: string }>();
  const showToast = useAppStore((s) => s.showToast);
  const [tab, setTab] = useState<Tab>('STOCK');
  const [g, setG] = useState<any>(null);
  const [inv, setInv] = useState<GodownInventoryRow | null>(null);
  const [others, setOthers] = useState<GodownInventoryRow[]>([]);
  const [listings, setListings] = useState<any[]>([]);
  const [ledger, setLedger] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [xfer, setXfer] = useState<{ ingredientId: string; toId: string | null; qty: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: '', address: '', city: '', state: '', postal: '', person: '', phone: '', capacity: '', type: '', reg: '' });

  const load = useCallback(async () => {
    const [d, i, l, led] = await Promise.all([
      newSupplierOpsService.getGodown(String(godownId)), newSupplierOpsService.listGodownInventory(),
      newSupplierOpsService.listGodownListings(String(godownId)), newSupplierOpsService.listGodownLedger(String(godownId)),
    ]);
    if (!d.ok) { setError(d.error); return; }
    setError(null); setG(d.data);
    setForm({ name: d.data.godown_name, address: d.data.address, city: d.data.city, state: d.data.state, postal: d.data.postal_code,
      person: d.data.contact_person ?? '', phone: d.data.contact_number ?? '', capacity: d.data.storage_capacity_kg ? String(d.data.storage_capacity_kg) : '',
      type: d.data.godown_type ?? '', reg: d.data.registration_details ?? '' });
    if (i.ok) { setInv(i.data.find((x) => x.godown_id === String(godownId)) ?? null); setOthers(i.data.filter((x) => x.godown_id !== String(godownId))); }
    if (l.ok) setListings(l.data);
    if (led.ok) setLedger(led.data);
  }, [godownId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (error) return <OpsScreen title="Godown"><OpsError message={error} onRetry={load} /></OpsScreen>;
  if (!g) return <OpsScreen title="Godown"><OpsMuted>Loading…</OpsMuted></OpsScreen>;

  const doTransfer = async (available: number) => {
    if (!xfer) return;
    const err = validateTransferInput(xfer.qty, available, !xfer.toId);
    if (err) { showToast(err); return; }
    setBusy(true);
    const r = await newSupplierOpsService.transferStock(xfer.ingredientId, xfer.toId!, Number(xfer.qty));
    setBusy(false);
    if (!r.ok) { showToast(r.error); return; }
    showToast('Stock transferred.'); setXfer(null); await load();
  };

  const photoPaths: string[] = Array.isArray(g.photo_paths) ? g.photo_paths.filter((x: unknown) => typeof x === 'string') : [];
  const savePhotos = async (next: string[]) => {
    setBusy(true);
    const r = await newSupplierOpsService.updateGodownProfile(g.id, { name: g.godown_name, address: g.address, city: g.city, state: g.state,
      postalCode: g.postal_code, contactPerson: g.contact_person ?? '', contactNumber: g.contact_number ?? '', capacityKg: null,
      godownType: g.godown_type ?? '', registrationDetails: g.registration_details ?? '', photoPaths: next });
    setBusy(false);
    if (!r.ok) showToast(r.error); else await load();
  };
  const addPhoto = async () => {
    if (photoPaths.length >= GODOWN_PHOTO_LIMIT) { showToast(`Up to ${GODOWN_PHOTO_LIMIT} godown photos are allowed.`); return; }
    setBusy(true);
    const up = await newSupplierHubService.pickAndUploadIngredientImage();
    setBusy(false);
    if (up.cancelled) return;
    if (up.error || !up.image) { showToast(up.error || 'Photo upload failed.'); return; }
    await savePhotos([...photoPaths, up.image.path]);
    showToast('Godown photo added.');
  };

  const save = async () => {
    const cap = form.capacity.trim() ? Number(form.capacity) : null;
    if (cap !== null && (!Number.isFinite(cap) || cap <= 0)) { showToast('Storage capacity must be a positive number.'); return; }
    setBusy(true);
    const r = await newSupplierOpsService.updateGodownProfile(g.id, { name: form.name, address: form.address, city: form.city, state: form.state,
      postalCode: form.postal, contactPerson: form.person, contactNumber: form.phone, capacityKg: cap, godownType: form.type, registrationDetails: form.reg });
    setBusy(false);
    if (!r.ok) showToast(r.error); else { showToast('Godown updated.'); await load(); }
  };

  return (
    <OpsScreen title={g.godown_name} onRefresh={load}>
      <OpsCard>
        <OpsRow label="Stored" value={`${inv?.stored_kg ?? 0} kg`} />
        <OpsRow label="Available / reserved" value={`${inv?.available_kg ?? 0} / ${inv?.reserved_kg ?? 0} kg`} />
        <OpsRow label="Capacity" value={inv?.storage_capacity_kg ? `${inv.storage_capacity_kg} kg` : 'Not set'} />
        <OpsRow label="Free capacity" value={inv?.free_capacity_kg == null ? 'Set a capacity to see this' : `${inv.free_capacity_kg} kg`} />
      </OpsCard>
      <OpsChips<Tab> options={[{ key: 'STOCK', label: 'Stock' }, { key: 'LEDGER', label: 'Movement history' }, { key: 'DETAILS', label: 'Details' }]} value={tab} onChange={setTab} />

      {tab === 'STOCK' ? (
        <>
          {listings.length === 0 ? <OpsMuted>No ingredients stored in this godown.</OpsMuted> : null}
          {listings.map((l) => {
            const x = xfer && xfer.ingredientId === l.id ? xfer : null;
            return (
            <OpsCard key={l.id}>
              <View style={opsStyles.rowGap}><View style={{ flex: 1 }}><OpsTitle>{l.name}</OpsTitle></View><StatusBadge label={l.isActive ? 'Active' : 'Inactive'} tone={l.isActive ? 'green' : 'grey'} /></View>
              <OpsMuted>{l.category}</OpsMuted>
              <OpsRow label="Available / reserved / total" value={`${l.availableKg} / ${l.reservedKg} / ${l.totalKg} kg`} />
              {others.length > 0 && l.availableKg > 0 ? (
                x ? (
                  <>
                    <OpsMuted>Move to godown</OpsMuted>
                    <View style={opsStyles.wrap}>
                      {others.map((o) => (
                        <Pressable key={o.godown_id} onPress={() => setXfer({ ...x, toId: o.godown_id })}>
                          <StatusBadge label={o.godown_name} tone={x.toId === o.godown_id ? 'green' : 'grey'} />
                        </Pressable>
                      ))}
                    </View>
                    <Input label={`Quantity (max ${l.availableKg} kg)`} keyboardType="decimal-pad" value={x.qty} onChangeText={(v) => setXfer({ ...x, qty: v })} />
                    <View style={opsStyles.wrap}>
                      <Button title="Transfer" compact loading={busy} onPress={() => doTransfer(l.availableKg)} />
                      <Button title="Cancel" compact variant="secondary" onPress={() => setXfer(null)} />
                    </View>
                  </>
                ) : <Button title="Transfer stock" compact variant="secondary" onPress={() => setXfer({ ingredientId: l.id, toId: null, qty: '' })} />
              ) : null}
            </OpsCard>
            );
          })}
          {others.length === 0 && listings.length > 0 ? <OpsMuted>Add another godown to transfer stock between godowns.</OpsMuted> : null}
        </>
      ) : null}

      {tab === 'LEDGER' ? (
        <>
          {ledger.length === 0 ? <OpsMuted>No stock movements recorded yet.</OpsMuted> : null}
          {ledger.map((e) => (
            <OpsMuted key={e.id}>{dateTime(e.createdAt)} · {e.ingredientName} · {e.changeType.replace(/_/g, ' ')} · {e.deltaKg > 0 ? '+' : ''}{e.deltaKg} kg → {e.newAvailableKg} kg{e.note ? ` · ${e.note}` : ''}</OpsMuted>
          ))}
        </>
      ) : null}

      {tab === 'DETAILS' ? (
        <OpsCard>
          <OpsCode>Godown details</OpsCode>
          <Input label="Godown name" value={form.name} onChangeText={(v) => setForm({ ...form, name: v })} />
          <Input label="Address" value={form.address} onChangeText={(v) => setForm({ ...form, address: v })} />
          <Input label="City" value={form.city} onChangeText={(v) => setForm({ ...form, city: v })} />
          <Input label="State" value={form.state} onChangeText={(v) => setForm({ ...form, state: v })} />
          <Input label="Postal code" value={form.postal} onChangeText={(v) => setForm({ ...form, postal: v })} />
          <Input label="Contact person" value={form.person} onChangeText={(v) => setForm({ ...form, person: v })} />
          <Input label="Contact number" keyboardType="phone-pad" value={form.phone} onChangeText={(v) => setForm({ ...form, phone: v })} />
          <Input label="Storage capacity (kg)" keyboardType="decimal-pad" value={form.capacity} onChangeText={(v) => setForm({ ...form, capacity: v })} />
          <Input label="Godown type" value={form.type} onChangeText={(v) => setForm({ ...form, type: v })} />
          <Input label="Registration details" value={form.reg} multiline onChangeText={(v) => setForm({ ...form, reg: v })} />
          <Button title="Save godown" loading={busy} onPress={save} />
          <OpsCode>Godown photos</OpsCode>
          {photoPaths.length === 0 ? <OpsMuted>No godown photos yet. Approved manufacturers can see photos of active godowns.</OpsMuted> : null}
          <View style={opsStyles.wrap}>
            {photoPaths.map((pth) => {
              const url = newSupplierOpsService.godownPhotoUrl(pth);
              return (
                <View key={pth} style={{ gap: 4 }}>
                  {url ? <Image source={{ uri: url }} style={{ width: 96, height: 96, borderRadius: 10 }} accessibilityLabel="Godown photo" /> : <OpsMuted>Photo unavailable</OpsMuted>}
                  <Button title="Remove" compact variant="secondary" disabled={busy} onPress={() => savePhotos(photoPaths.filter((x) => x !== pth))} />
                </View>
              );
            })}
          </View>
          <Button title={`Add godown photo (${photoPaths.length}/${GODOWN_PHOTO_LIMIT})`} variant="secondary" loading={busy} onPress={addPhoto} />
          <OpsMuted>A godown that still holds stock cannot be deleted; transfer its stock first.</OpsMuted>
        </OpsCard>
      ) : null}
    </OpsScreen>
  );
}

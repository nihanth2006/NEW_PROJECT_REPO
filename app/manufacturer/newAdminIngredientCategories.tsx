import React, { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { View } from 'react-native';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { Input } from '@/components/common/Input';
import { OpsCard, OpsCode, OpsError, OpsH, OpsMuted, OpsScreen, opsStyles } from '@/components/common/newSupplierOpsUi';
import { useAppStore } from '@/store/useAppStore';
import { newSupplierOpsService } from '@/services/newSupplierOpsService';

/** Admin: manage the ingredient categories suppliers choose from (new_ingredient_categories; writes are admin-only via RLS). */
export default function NewAdminIngredientCategories() {
  const showToast = useAppStore((s) => s.showToast);
  const [rows, setRows] = useState<{ id: string; name: string; sortOrder: number; isActive: boolean }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(''); const [order, setOrder] = useState('100');
  const load = useCallback(async () => {
    const r = await newSupplierOpsService.listCategories(true);
    if (r.ok) { setRows(r.data); setError(null); } else setError(r.error);
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  const add = async () => {
    if (name.trim().length < 2) { showToast('Enter a category name.'); return; }
    const r = await newSupplierOpsService.saveCategory({ name, sortOrder: Number(order) || 100, isActive: true });
    if (!r.ok) showToast(r.error); else { setName(''); showToast('Category added.'); await load(); }
  };
  const toggle = async (c: (typeof rows)[number]) => {
    const r = await newSupplierOpsService.saveCategory({ id: c.id, name: c.name, sortOrder: c.sortOrder, isActive: !c.isActive });
    if (!r.ok) showToast(r.error); else await load();
  };
  return (
    <OpsScreen title="Ingredient categories" onRefresh={load}>
      {error ? <OpsError message={error} onRetry={load} /> : null}
      <OpsCard>
        <OpsCode>Add a category</OpsCode>
        <Input label="Name" value={name} onChangeText={setName} />
        <Input label="Sort order" keyboardType="number-pad" value={order} onChangeText={setOrder} />
        <Button title="Add category" compact onPress={add} />
      </OpsCard>
      <OpsH>Categories ({rows.length})</OpsH>
      {rows.map((c) => (
        <OpsCard key={c.id}>
          <View style={opsStyles.rowGap}>
            <View style={{ flex: 1 }}><OpsCode>{c.name}</OpsCode><OpsMuted>order {c.sortOrder}</OpsMuted></View>
            <StatusBadge label={c.isActive ? 'Active' : 'Inactive'} tone={c.isActive ? 'green' : 'grey'} />
            <Button title={c.isActive ? 'Deactivate' : 'Activate'} compact variant="secondary" onPress={() => toggle(c)} />
          </View>
        </OpsCard>
      ))}
      <OpsMuted>Deactivating a category hides it from new listings; existing listings keep their category.</OpsMuted>
    </OpsScreen>
  );
}

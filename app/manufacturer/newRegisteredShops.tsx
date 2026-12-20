import React, { useCallback, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';
import { newMfgBackend } from '@/services/newMfgBackendService';

type Outlet = { id: string; name: string; contact_person: string; phone: string; address: string; city: string; status: string };

export default function ManufacturerRegisteredShopsScreen() {
  const showToast = useAppStore((s) => s.showToast);
  const [outlets, setOutlets] = useState<Outlet[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!supabase) return;
    const { data, error } = await supabase.from('new_outlets').select('id, name, contact_person, phone, address, city, status').order('name');
    if (error) showToast(error.message);
    else setOutlets((data ?? []) as Outlet[]);
  }, [showToast]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const openNew = () => { setEditId(null); setName(''); setContact(''); setPhone(''); setAddress(''); setCity(''); setModalOpen(true); };
  const openEdit = (o: Outlet) => { setEditId(o.id); setName(o.name); setContact(o.contact_person); setPhone(o.phone); setAddress(o.address); setCity(o.city); setModalOpen(true); };

  const handleSave = async () => {
    if (name.trim().length < 2) { showToast('Enter the outlet name.'); return; }
    setBusy(true);
    try {
      await newMfgBackend.outletSave(editId, name.trim(), contact.trim(), phone.trim(), address.trim(), city.trim());
      setModalOpen(false);
      showToast(`Outlet "${name.trim()}" saved`);
      await load();
    } catch (e: any) {
      showToast(e?.message ?? 'Could not save the outlet.');
    } finally { setBusy(false); }
  };

  return (
    <BurgundyCanvas>
      <TopBar title="Outlets" showBack avatarText="RS" />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Button title="+ Add Outlet" fullWidth onPress={openNew} style={{ marginBottom: 14 }}
          leftIcon={<Ionicons name="storefront-outline" size={17} color={Burgundy.creamBtnText} />} />
        {outlets.length === 0 ? (
          <View style={styles.emptyCard}>
            <FrostedBackdrop />
            <Ionicons name="storefront-outline" size={38} color={Burgundy.creamMuted} />
            <Text style={styles.emptyTitle}>No outlets yet</Text>
            <Text style={styles.emptySub}>Add an outlet to allocate finished stock to it.</Text>
          </View>
        ) : outlets.map((o) => (
          <Pressable key={o.id} style={styles.card} onPress={() => openEdit(o)}>
            <FrostedBackdrop />
            <View style={styles.cardTop}>
              <Text style={styles.shopName}>{o.name}</Text>
              <StatusBadge label={o.status} tone={o.status === 'ACTIVE' ? 'green' : 'grey'} />
            </View>
            <Text style={styles.ownerText}>{o.contact_person || 'No contact'}{o.phone ? ` · ${o.phone}` : ''}</Text>
            <Text style={styles.addressText}>{[o.address, o.city].filter(Boolean).join(', ') || 'No address'}</Text>
          </Pressable>
        ))}

        <Modal visible={modalOpen} transparent animationType="slide" onRequestClose={() => setModalOpen(false)}>
          <Pressable style={styles.backdrop} onPress={() => setModalOpen(false)}>
            <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
              <FrostedBackdrop variant="elevated" intensity={38} />
              <Text style={styles.modalTitle}>{editId ? 'Edit Outlet' : 'Add Outlet'}</Text>
              <TextInput value={name} onChangeText={setName} placeholder="Outlet name" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
              <TextInput value={contact} onChangeText={setContact} placeholder="Contact person" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
              <TextInput value={phone} onChangeText={setPhone} placeholder="Phone" keyboardType="phone-pad" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
              <TextInput value={address} onChangeText={setAddress} placeholder="Address" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
              <TextInput value={city} onChangeText={setCity} placeholder="City" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
              <Button title={busy ? 'Saving…' : 'Save Outlet'} fullWidth disabled={busy} onPress={handleSave} />
            </Pressable>
          </Pressable>
        </Modal>
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 100 },
  emptyCard: {
    marginTop: 20,
    backgroundColor: Burgundy.glass,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    borderRadius: Radii.xl,
    padding: 32,
    alignItems: 'center',
    gap: 8,
    ...WebGlassStyle.card(20),
  },
  emptyTitle: { fontFamily: Fonts.serif, fontSize: 18, color: Burgundy.cream },
  emptySub: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted, textAlign: 'center' },
  card: {
    marginTop: 10,
    backgroundColor: Burgundy.glass,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    borderRadius: Radii.lg,
    padding: 14,
    gap: 4,
    position: 'relative',
    overflow: 'hidden',
    ...WebGlassStyle.card(18),
  },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  shopName: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  ownerText: { fontFamily: Fonts.sansSemiBold, fontSize: 12, color: Burgundy.goldLight },
  addressText: { fontFamily: Fonts.sans, fontSize: 11.5, color: Burgundy.creamMuted },
  backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.56)', justifyContent: 'flex-end', alignItems: 'center' },
  sheet: {
    width: '100%',
    maxWidth: 460,
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: '#FFFFFF',
    borderTopWidth: 2,
    borderColor: '#D97706',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    gap: 12,
    ...WebGlassStyle.elevated(28),
  },
  modalTitle: { fontFamily: Fonts.serif, fontSize: 21, color: Burgundy.cream },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    borderRadius: Radii.md,
    backgroundColor: Burgundy.glassInput,
    paddingHorizontal: 12,
    fontFamily: Fonts.sans,
    fontSize: 13,
    color: Burgundy.cream,
    ...WebGlassStyle.input(14),
  },
});

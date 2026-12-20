import React, { useCallback, useEffect, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import {
  OpsCard, OpsError, OpsH, OpsMuted, OpsScreen, OpsStat, OpsStatGrid, OpsTitle, inr, opsStyles,
} from '@/components/common/newSupplierOpsUi';
import { Burgundy, Fonts } from '@/constants/theme';
import { useAppStore } from '@/store/useAppStore';
import { newSupplierOpsService } from '@/services/newSupplierOpsService';
import { useRootBackProtection } from '@/services/newAuthSecurityGuard';
import { subscribeSupplierChanges } from '@/services/newSupplierRealtimeService';

type OverviewResult = Awaited<ReturnType<typeof newSupplierOpsService.homeOverview>>;
type Overview = Extract<OverviewResult, { ok: true }>['data'];

const HUB: { icon: keyof typeof Ionicons.glyphMap; title: string; sub: string; route: string }[] = [
  { icon: 'cube-outline', title: 'My Stocks', sub: 'Listings, quantities, prices, availability', route: '/supplier/newSupplierHubDashboard' },
  { icon: 'add-circle-outline', title: 'Add Ingredient', sub: 'Publish a new raw-material listing', route: '/supplier/newAddIngredient' },
  { icon: 'business-outline', title: 'My Godowns', sub: 'Godowns, godown-wise stock, transfers', route: '/supplier/newGodowns' },
  { icon: 'help-circle-outline', title: 'Inquiries', sub: 'Manufacturer inquiries and quotations', route: '/supplier/newSupplierHubDashboard' },
  { icon: 'chatbubbles-outline', title: 'Business Chat Inbox', sub: 'One shared chat with manufacturers', route: '/supplier/newSupplierChatInbox' },
  { icon: 'storefront-outline', title: 'Incoming Manufacturer Requests', sub: 'Open requests you can answer', route: '/supplier/newIncomingRequests' },
];

/** Supplier Home = Supplier Hub + live overview. Every figure is counted from Supabase; a new account shows zeros. */
export default function SupplierHomeScreen() {
  const router = useRouter();
  useRootBackProtection('Supplier');
  const supplierProfile = useAppStore((s) => s.supplierProfile);
  const customerUser = useAppStore((s) => s.customerUser);
  const [ov, setOv] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await newSupplierOpsService.homeOverview();
    if (r.ok) { setOv(r.data); setError(null); } else setError(r.error);
    setLoading(false);
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  // Live overview: own purchase orders, offers, shipments, private requirements and notifications (RLS-filtered).
  const supplierUserId = customerUser?.id;
  useEffect(() => subscribeSupplierChanges(supplierUserId, () => {
    void newSupplierOpsService.homeOverview().then((r) => { if (r.ok) { setOv(r.data); setError(null); } });
  }, undefined, ['orders', 'offers', 'shipments', 'requirements', 'notifications']), [supplierUserId]);

  const org = supplierProfile?.orgName || customerUser?.fullName || 'Supplier';
  const status = String(supplierProfile?.verificationStatus ?? '');
  const initials = org.split(/\s+/).slice(0, 2).map((w: string) => w[0]?.toUpperCase() ?? '').join('') || 'SP';
  const kg = (v: number) => `${v.toLocaleString('en-IN', { maximumFractionDigits: 3 })} kg`;

  return (
    <OpsScreen title="Supplier Hub" showBack={false} avatarText={initials} refreshing={loading} onRefresh={load} bottomPad={116}>
      <OpsCard>
        <View style={opsStyles.rowGap}>
          <View style={{ flex: 1 }}><OpsTitle>{org}</OpsTitle></View>
          {status ? <StatusBadge label={status.toUpperCase()} tone={/verified|approved/i.test(status) ? 'green' : 'amber'} /> : null}
        </View>
        <OpsMuted>Overview from your live records.</OpsMuted>
      </OpsCard>

      <OpsH>Quick actions</OpsH>
      <View style={opsStyles.wrap}>
        <Button title="Open Supplier Hub" compact onPress={() => router.push('/supplier/newSupplierHubDashboard' as any)} />
        <Button title="Add Ingredient" compact variant="secondary" onPress={() => router.push('/supplier/newAddIngredient' as any)} />
        <Button title="Manage Godowns" compact variant="secondary" onPress={() => router.push('/supplier/newGodowns' as any)} />
        <Button title="Business Chat" compact variant="secondary" onPress={() => router.push('/supplier/newSupplierChatInbox' as any)} />
      </View>

      <OpsH>Supplier Hub</OpsH>
      <View style={styles.menu}>
        {HUB.map((h, i) => (
          <Pressable key={h.title} onPress={() => router.push(h.route as any)} style={[styles.row, i < HUB.length - 1 && styles.rowBorder]}>
            <Ionicons name={h.icon} size={20} color={Burgundy.goldLight} />
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>{h.title}</Text>
              <Text style={styles.rowSub}>{h.sub}</Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={Burgundy.creamMuted} />
          </Pressable>
        ))}
      </View>

      <OpsH>Overview</OpsH>
      {error ? <OpsError message={error} onRetry={load} /> : null}
      {ov ? (
        <>
          <OpsStatGrid>
            <OpsStat label="LISTED INGREDIENTS" value={String(ov.listings)} />
            <OpsStat label="AVAILABLE STOCK" value={kg(ov.availableKg)} />
            <OpsStat label="RESERVED STOCK" value={kg(ov.reservedKg)} />
            <OpsStat label="PENDING INQUIRIES" value={String(ov.inquiries)} />
            <OpsStat label="INCOMING REQUESTS" value={String(ov.openRequests)} sub="open from manufacturers" />
            <OpsStat label="PENDING QUOTATIONS" value={String(ov.pendingQuotations)} />
            <OpsStat label="NEW ORDERS" value={String(ov.newOrders)} />
            <OpsStat label="CONFIRMED ORDERS" value={String(ov.confirmedOrders)} />
            <OpsStat label="PENDING DELIVERIES" value={String(ov.pendingDeliveries)} />
            <OpsStat label="COMPLETED ORDERS" value={String(ov.completedOrders)} />
            <OpsStat label="INVOICED" value={inr(ov.invoiced)} sub="revenue billed" />
            <OpsStat label="RECEIVABLES" value={inr(ov.outstanding)} sub="outstanding" />
          </OpsStatGrid>
        </>
      ) : null}
    </OpsScreen>
  );
}

const styles = StyleSheet.create({
  menu: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: 16, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  rowBorder: { borderBottomWidth: 1, borderBottomColor: Burgundy.glassBorder },
  rowTitle: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.cream },
  rowSub: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
});

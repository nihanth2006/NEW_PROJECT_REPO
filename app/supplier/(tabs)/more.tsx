import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { StatusBadge } from '@/components/common/StatusBadge';
import { OpsCard, OpsScreen, OpsTitle, OpsMuted, opsStyles } from '@/components/common/newSupplierOpsUi';
import { Burgundy, Fonts } from '@/constants/theme';
import { useAppStore } from '@/store/useAppStore';

const ITEMS: { icon: keyof typeof Ionicons.glyphMap; title: string; sub: string; route: string }[] = [
  { icon: 'person-outline', title: 'Supplier Profile', sub: 'Business, contact, bank details, verification', route: '/supplier/profile' },
  { icon: 'ribbon-outline', title: 'FPO Profile & Business Documents', sub: 'Registration details, documents and review history', route: '/supplier/newFpoProfile' },
  { icon: 'business-outline', title: 'Godown Management', sub: 'Godowns, godown-wise stock, ledger, transfers', route: '/supplier/newGodowns' },
  { icon: 'document-text-outline', title: 'Quotations', sub: 'Quotations you have sent and their status', route: '/supplier/quotations' },
  { icon: 'receipt-outline', title: 'Invoices & Receivables', sub: 'Invoices, receipts and outstanding amounts', route: '/supplier/invoices' },
  { icon: 'bar-chart-outline', title: 'Supplier Analytics', sub: 'Orders, revenue, deliveries, stock', route: '/supplier/analytics' },
  { icon: 'shield-checkmark-outline', title: 'Quality documents', sub: 'Certificates and compliance documents on file', route: '/supplier/quality' },
  { icon: 'notifications-outline', title: 'Notifications', sub: 'Orders, shipments, requests, documents', route: '/shared/notifications' },
  { icon: 'list-outline', title: 'Audit Logs', sub: 'Who changed what, and when', route: '/supplier/newSupplierAuditLogs' },
  { icon: 'settings-outline', title: 'Settings', sub: 'Account and sign out', route: '/supplier/newSupplierSettings' },
];

/** More: supplier management entries. Names and status come from the signed-in supplier profile; no placeholder identity. */
export default function SupplierMoreScreen() {
  const router = useRouter();
  const supplierProfile = useAppStore((s) => s.supplierProfile);
  const customerUser = useAppStore((s) => s.customerUser);
  const org = supplierProfile?.orgName || customerUser?.fullName || 'Supplier';
  const status = String(supplierProfile?.verificationStatus ?? '');
  const initials = org.split(/\s+/).slice(0, 2).map((w: string) => w[0]?.toUpperCase() ?? '').join('') || 'SP';
  return (
    <OpsScreen title="More" showBack={false} avatarText={initials} bottomPad={116}>
      <OpsCard onPress={() => router.push('/supplier/profile' as any)}>
        <View style={opsStyles.rowGap}>
          <View style={{ flex: 1 }}>
            <OpsTitle>{org}</OpsTitle>
            <OpsMuted>{[supplierProfile?.city, supplierProfile?.state].filter(Boolean).join(', ') || 'Location not set'}</OpsMuted>
          </View>
          {status ? <StatusBadge label={status.toUpperCase()} tone={/verified|approved/i.test(status) ? 'green' : 'amber'} /> : null}
        </View>
      </OpsCard>
      <View style={styles.menu}>
        {ITEMS.map((item, i) => (
          <Pressable key={item.title} onPress={() => router.push(item.route as any)} style={[styles.row, i < ITEMS.length - 1 && styles.rowBorder]}>
            <Ionicons name={item.icon} size={20} color={Burgundy.goldLight} />
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>{item.title}</Text>
              <Text style={styles.rowSub}>{item.sub}</Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={Burgundy.creamMuted} />
          </Pressable>
        ))}
      </View>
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

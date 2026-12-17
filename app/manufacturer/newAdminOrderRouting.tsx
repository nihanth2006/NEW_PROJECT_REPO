import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { BrandPalette, Burgundy, Fonts, Radii, Shadows, WebGlassStyle } from '@/constants/theme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { EmptyState } from '@/components/common/EmptyState';
import { useAppStore } from '@/store/useAppStore';
import {
  adminAssignFulfillmentManufacturerApi,
  fetchAdminUnmappedOrdersApi,
  type AdminUnmappedFulfillmentRow,
  type ApprovedManufacturerOption,
} from '@/services/newCustomerOrderService';

export default function AdminOrderRoutingResolutionScreen() {
  const showToast = useAppStore((s) => s.showToast);
  const [rows, setRows] = useState<AdminUnmappedFulfillmentRow[]>([]);
  const [manufacturers, setManufacturers] = useState<ApprovedManufacturerOption[]>([]);
  const [selectedMfgByFulfillment, setSelectedMfgByFulfillment] = useState<Record<string, string>>({});
  const [saveMappingByFulfillment, setSaveMappingByFulfillment] = useState<Record<string, boolean>>({});
  const [noteByFulfillment, setNoteByFulfillment] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadQueue = useCallback(async (isPull = false) => {
    if (isPull) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminUnmappedOrdersApi();
      setRows(res.pendingFulfillments);
      setManufacturers(res.approvedManufacturers);
    } catch (err: any) {
      setError(err?.message || 'Unable to load unmapped order resolution queue.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadQueue(false);
    }, [loadQueue])
  );

  const handleAssign = async (row: AdminUnmappedFulfillmentRow) => {
    const selectedMfgId = selectedMfgByFulfillment[row.fulfillmentId];
    if (!selectedMfgId) {
      showToast('Select an Approved Manufacturer before routing.');
      return;
    }
    if (submittingId) return;
    setSubmittingId(row.fulfillmentId);
    try {
      const saveMapping = saveMappingByFulfillment[row.fulfillmentId] !== false;
      const notes = noteByFulfillment[row.fulfillmentId]?.trim() || undefined;
      await adminAssignFulfillmentManufacturerApi({
        orderId: row.orderId,
        fulfillmentId: row.fulfillmentId,
        manufacturerId: selectedMfgId,
        saveProductMapping: saveMapping,
        notes,
      });
      const assignedMfg = manufacturers.find((m) => m.userId === selectedMfgId);
      showToast(
        `Order #${row.orderNumber} routed to ${assignedMfg?.businessName || 'Manufacturer'}.`
      );
      await loadQueue(true);
    } catch (err: any) {
      showToast(err?.message || 'Failed to route unmapped order.');
    } finally {
      setSubmittingId(null);
    }
  };

  return (
    <BurgundyCanvas style={styles.root}>
      <TopBar
        title="Unmapped Order Routing"
        showBack
        rightAction={
          <Pressable
            onPress={() => loadQueue(true)}
            accessibilityRole="button"
            accessibilityLabel="Refresh unmapped order queue"
            style={styles.refreshBtn}
          >
            <Ionicons name="refresh" size={18} color={BrandPalette.white} />
          </Pressable>
        }
      />
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => loadQueue(true)}
            tintColor={Burgundy.goldLight}
          />
        }
      >
        <View style={[styles.heroCard, WebGlassStyle.elevated(22)]}>
          <FrostedBackdrop intensity={28} variant="elevated" highlightOpacity={0.24} />
          <Text style={styles.heroKicker}>SUPER ADMIN RESOLUTION QUEUE</Text>
          <Text style={styles.heroTitle}>Pending Order Routing</Text>
          <Text style={styles.heroSub}>
            Orders containing unmapped products never fall back to an arbitrary manufacturer. Assign
            each segment to its verified Approved Manufacturer below.
          </Text>
        </View>

        {loading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator color={Burgundy.goldLight} size="large" />
            <Text style={styles.centerText}>Loading unmapped order fulfillments...</Text>
          </View>
        ) : error ? (
          <EmptyState
            icon="alert-circle-outline"
            title="Unable to load resolution queue"
            description={error}
            actionLabel="Retry"
            onAction={() => loadQueue(false)}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon="checkmark-circle-outline"
            title="All Orders Routed"
            description="Every customer order item has a verified product-to-manufacturer mapping."
          />
        ) : (
          rows.map((row) => {
            const chosenMfgId = selectedMfgByFulfillment[row.fulfillmentId] || '';
            const saveMapping = saveMappingByFulfillment[row.fulfillmentId] !== false;
            const isSubmitting = submittingId === row.fulfillmentId;

            return (
              <View
                key={row.fulfillmentId}
                style={[styles.card, WebGlassStyle.card(20)]}
                testID={`admin-unmapped-card-${row.fulfillmentId}`}
              >
                <FrostedBackdrop intensity={24} variant="default" highlightOpacity={0.2} />
                <View style={styles.headRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.orderNum}>Order #{row.orderNumber}</Text>
                    <Text style={styles.metaText}>
                      {row.customerName}
                      {row.customerPhone ? ` · ${row.customerPhone}` : ''}
                    </Text>
                    <Text style={styles.metaText}>
                      ₹{row.total.toLocaleString('en-IN')} · {row.paymentMethod} ({row.paymentStatus})
                    </Text>
                  </View>
                  <StatusBadge label="NEEDS ROUTING" tone="amber" />
                </View>

                <View style={styles.itemsBox}>
                  {row.items.map((item, idx) => (
                    <View key={`${row.fulfillmentId}-${item.productId}-${idx}`} style={styles.itemRow}>
                      <Text style={styles.itemName}>
                        {item.name} ({item.sizeLabel}) × {item.quantity}
                      </Text>
                      <Text style={styles.itemId}>Product ID: {item.productId}</Text>
                    </View>
                  ))}
                </View>

                <Text style={styles.sectionLabel}>Select Approved Manufacturer</Text>
                {manufacturers.length === 0 ? (
                  <Text style={styles.emptyHint}>
                    No Approved Manufacturers are currently active in the directory.
                  </Text>
                ) : (
                  <View style={styles.mfgGrid}>
                    {manufacturers.map((m) => {
                      const active = chosenMfgId === m.userId;
                      return (
                        <Pressable
                          key={`${row.fulfillmentId}-${m.userId}`}
                          onPress={() =>
                            setSelectedMfgByFulfillment((prev) => ({
                              ...prev,
                              [row.fulfillmentId]: m.userId,
                            }))
                          }
                          style={[styles.mfgChip, active && styles.mfgChipActive]}
                        >
                          <Ionicons
                            name={active ? 'radio-button-on' : 'radio-button-off'}
                            size={16}
                            color={active ? BrandPalette.white : BrandPalette.blue}
                          />
                          <Text
                            style={[styles.mfgChipText, active && styles.mfgChipTextActive]}
                            numberOfLines={1}
                          >
                            {m.businessName}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                )}

                <View style={styles.switchRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.switchLabel}>Save verified mapping for future orders</Text>
                    <Text style={styles.switchSub}>
                      Updates product ownership so subsequent checkouts route automatically
                    </Text>
                  </View>
                  <Switch
                    value={saveMapping}
                    onValueChange={(val) =>
                      setSaveMappingByFulfillment((prev) => ({
                        ...prev,
                        [row.fulfillmentId]: val,
                      }))
                    }
                    trackColor={{ false: '#CBD5E1', true: BrandPalette.emerald }}
                  />
                </View>

                <TextInput
                  value={noteByFulfillment[row.fulfillmentId] ?? ''}
                  onChangeText={(val) =>
                    setNoteByFulfillment((prev) => ({
                      ...prev,
                      [row.fulfillmentId]: val,
                    }))
                  }
                  placeholder="Optional routing note for audit trail"
                  placeholderTextColor={BrandPalette.textMuted}
                  style={styles.noteInput}
                />

                <Pressable
                  disabled={!chosenMfgId || isSubmitting}
                  onPress={() => handleAssign(row)}
                  style={[
                    styles.assignBtn,
                    (!chosenMfgId || isSubmitting) && styles.assignBtnDisabled,
                  ]}
                >
                  <Ionicons name="checkmark-circle-outline" size={18} color={BrandPalette.white} />
                  <Text style={styles.assignBtnText}>
                    {isSubmitting ? 'Assigning & Routing...' : 'Assign & Route Order'}
                  </Text>
                </Pressable>
              </View>
            );
          })
        )}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 110, gap: 12 },
  refreshBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.36)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroCard: {
    backgroundColor: Burgundy.glassElevated,
    borderRadius: Radii.xl,
    padding: 16,
    gap: 6,
    borderWidth: 1,
    borderColor: Burgundy.glassBorderStrong,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  heroKicker: { fontFamily: Fonts.sansBold, fontSize: 10, letterSpacing: 1.1, color: Burgundy.goldLight },
  heroTitle: { fontFamily: Fonts.serif, fontSize: 21, color: Burgundy.cream },
  heroSub: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamSoft, lineHeight: 18 },
  centerBox: { padding: 36, alignItems: 'center', gap: 10 },
  centerText: { fontFamily: Fonts.sans, fontSize: 13, color: Burgundy.creamSoft },
  card: {
    backgroundColor: BrandPalette.white,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: BrandPalette.borderLight,
    padding: 15,
    gap: 10,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  headRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  orderNum: { fontFamily: Fonts.serif, fontSize: 18, color: BrandPalette.textDark },
  metaText: { fontFamily: Fonts.sans, fontSize: 12, color: BrandPalette.textSecondary, marginTop: 2 },
  itemsBox: {
    backgroundColor: BrandPalette.warmCream,
    borderRadius: 12,
    padding: 10,
    gap: 6,
    borderWidth: 1,
    borderColor: BrandPalette.borderCream,
  },
  itemRow: { gap: 2 },
  itemName: { fontFamily: Fonts.sansBold, fontSize: 12.5, color: BrandPalette.textDark },
  itemId: { fontFamily: Fonts.sans, fontSize: 11, color: BrandPalette.textMuted },
  sectionLabel: { fontFamily: Fonts.sansBold, fontSize: 12, color: BrandPalette.blueDark },
  emptyHint: { fontFamily: Fonts.sans, fontSize: 12, color: BrandPalette.textMuted },
  mfgGrid: { gap: 6 },
  mfgChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BrandPalette.borderLight,
    backgroundColor: '#F8FAFC',
  },
  mfgChipActive: {
    backgroundColor: BrandPalette.blue,
    borderColor: BrandPalette.blue,
  },
  mfgChipText: { flex: 1, fontFamily: Fonts.sansBold, fontSize: 13, color: BrandPalette.textDark },
  mfgChipTextActive: { color: BrandPalette.white },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  switchLabel: { fontFamily: Fonts.sansBold, fontSize: 12.5, color: BrandPalette.textDark },
  switchSub: { fontFamily: Fonts.sans, fontSize: 11, color: BrandPalette.textMuted, marginTop: 1 },
  noteInput: {
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BrandPalette.borderLight,
    backgroundColor: '#F8FAFC',
    paddingHorizontal: 12,
    fontFamily: Fonts.sans,
    fontSize: 12.5,
    color: BrandPalette.textDark,
  },
  assignBtn: {
    minHeight: 44,
    borderRadius: Radii.pill,
    backgroundColor: BrandPalette.emerald,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  assignBtnDisabled: {
    opacity: 0.5,
  },
  assignBtnText: { fontFamily: Fonts.sansBold, fontSize: 13.5, color: BrandPalette.white },
});

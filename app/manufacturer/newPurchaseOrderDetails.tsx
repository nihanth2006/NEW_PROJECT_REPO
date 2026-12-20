import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Burgundy, Fonts, Radii, Shadows, WebGlassStyle } from '@/constants/theme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { EmptyState } from '@/components/common/EmptyState';
import { formatINR, formatWeight } from '@/utils/format';
import { newPurchaseOrderLifecycleService, PoLifecycleDetails } from '@/services/newPurchaseOrderLifecycleService';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/store/useAppStore';
import { newSupplierPaymentService } from '@/services/newSupplierPaymentService';
import { purchaseOrderPaymentView } from '@/services/newSupplierPaymentRules';

type PoPayment = { id: string; status: string; amount: number; razorpayPaymentId: string | null; paidAt: string | null; failureReason: string | null; createdAt: string };
type PoInvoice = { id: string; number: string; kind: string; quantity: number; unit: string; total: number; outstanding: number; state: string; dueDate: string };

export default function NewPurchaseOrderDetailsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const poId = typeof params.poId === 'string' ? params.poId : typeof params.id === 'string' ? params.id : '';

  const [lifecycle, setLifecycle] = useState<PoLifecycleDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [payments, setPayments] = useState<PoPayment[]>([]);
  const [invoices, setInvoices] = useState<PoInvoice[]>([]);
  const [razorpayAvailable, setRazorpayAvailable] = useState(false);
  const [paying, setPaying] = useState(false);
  const showToast = useAppStore((s) => s.showToast);
  const manufacturerProfile = useAppStore((s) => s.manufacturerProfile);
  const customerUser = useAppStore((s) => s.customerUser);

  const loadLifecycle = useCallback(async (silent = false) => {
    if (!poId) {
      setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    const data = await newPurchaseOrderLifecycleService.getPoLifecycle(poId);
    setLifecycle(data);
    if (supabase && data) {
      // RLS: only the two parties of the PO can read its payment requests and invoices.
      const [{ data: reqs }, { data: invs }] = await Promise.all([
        supabase.from('new_supplier_payment_requests')
          .select('id,status,agreed_amount_inr,razorpay_payment_id,paid_at,failure_reason,created_at')
          .eq('purchase_order_id', poId).order('created_at', { ascending: false }),
        supabase.from('new_supplier_receivables')
          .select('invoice_id,invoice_number,invoice_kind,quantity,unit,total_amount,outstanding_amount,payment_state,due_date')
          .eq('purchase_order_id', poId).order('invoice_number', { ascending: true }),
      ]);
      setPayments((reqs ?? []).map((r: any) => ({
        id: r.id, status: r.status, amount: Number(r.agreed_amount_inr), razorpayPaymentId: r.razorpay_payment_id ?? null,
        paidAt: r.paid_at ?? null, failureReason: r.failure_reason ?? null, createdAt: r.created_at,
      })));
      setInvoices((invs ?? []).map((r: any) => ({
        id: r.invoice_id, number: r.invoice_number, kind: r.invoice_kind ?? 'ORIGINAL', quantity: Number(r.quantity), unit: r.unit,
        total: Number(r.total_amount), outstanding: Number(r.outstanding_amount), state: r.payment_state, dueDate: r.due_date,
      })));
      if (data.po?.paymentStatus === 'UNPAID' && data.po?.status === 'AWAITING_PAYMENT' && data.po?.conversationId) {
        const rp = await newSupplierPaymentService.getEligibleOrders(String((data.po as any).conversationId ?? '')).catch(() => null);
        setRazorpayAvailable(Boolean(rp?.ok && rp.razorpayConfigured));
      }
    }
    setLoading(false);
  }, [poId]);

  useEffect(() => {
    loadLifecycle();
  }, [loadLifecycle]);

  // Realtime: payment verified (PO -> PAID/CONFIRMED), payment requests and new invoices refresh this screen.
  useEffect(() => {
    if (!supabase || !poId) return;
    const client = supabase;
    const channel = client
      .channel(`new-po-detail-${poId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'new_purchase_orders', filter: `id=eq.${poId}` }, () => loadLifecycle(true))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'new_supplier_payment_requests', filter: `purchase_order_id=eq.${poId}` }, () => loadLifecycle(true))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'new_supplier_invoices', filter: `purchase_order_id=eq.${poId}` }, () => loadLifecycle(true))
      .subscribe();
    return () => { client.removeChannel(channel); };
  }, [poId, loadLifecycle]);

  const handlePayNow = async () => {
    if (paying) return;
    setPaying(true);
    try {
      const result = await newSupplierPaymentService.payNow({
        orderId: poId,
        prefill: {
          name: manufacturerProfile?.companyName || manufacturerProfile?.fullName || customerUser?.fullName || undefined,
          email: customerUser?.email || undefined,
          contact: customerUser?.mobile || undefined,
        },
      });
      if (result.ok && result.alreadyPaid) showToast('This purchase order is already paid.');
      else if (result.ok) showToast('Payment verified by Razorpay. The purchase order is confirmed.');
      else if (result.cancelled) showToast(result.error || 'Payment cancelled. You were not charged.');
      else showToast(result.error || 'Payment was not verified. The order is still unpaid.');
    } finally {
      setPaying(false);
      loadLifecycle(true);
    }
  };

  if (!poId) {
    return (
      <BurgundyCanvas style={styles.root}>
        <TopBar title="Purchase Order Details" showBack />
        <EmptyState
          icon="alert-circle-outline"
          title="Purchase Order ID missing"
          description="Please select a valid purchase order from the list."
          actionLabel="View Purchase Orders"
          onAction={() => router.push('/manufacturer/newPurchaseOrders')}
        />
      </BurgundyCanvas>
    );
  }

  if (loading) {
    return (
      <BurgundyCanvas style={styles.root}>
        <TopBar title="Purchase Order Details" showBack />
        <View style={styles.loadingBox}>
          <Text style={styles.loadingText}>Loading purchase order lifecycle...</Text>
        </View>
      </BurgundyCanvas>
    );
  }

  if (!lifecycle) {
    return (
      <BurgundyCanvas style={styles.root}>
        <TopBar title="Purchase Order Details" showBack />
        <EmptyState
          icon="document-text-outline"
          title="Purchase Order not found"
          description={`Could not find order #${poId} in Supabase records.`}
          actionLabel="Back to Purchase Orders"
          onAction={() => router.push('/manufacturer/newPurchaseOrders')}
        />
      </BurgundyCanvas>
    );
  }

  const { po, stages, requirement } = lifecycle;

  return (
    <BurgundyCanvas style={styles.root}>
      <TopBar title={`${po.poNumber || 'PO'} Lifecycle`} showBack />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={[styles.summaryCard, WebGlassStyle.elevated(24)]}>
          <FrostedBackdrop intensity={28} variant="elevated" highlightOpacity={0.24} />
          <View style={styles.sumTop}>
            <View>
              <Text style={styles.sumKicker}>PURCHASE ORDER & LIFECYCLE</Text>
              <Text style={styles.sumTitle}>{po.poNumber || po.id}</Text>
            </View>
            <StatusBadge label={String(po.status).replace(/_/g, ' ')} tone={po.status === 'CANCELLED' ? 'red' : po.status === 'AWAITING_PAYMENT' ? 'amber' : 'green'} />
          </View>

          <View style={styles.grid2Col}>
            <View style={styles.sumItem}>
              <Text style={styles.sumLabel}>Supplier</Text>
              <Text style={styles.sumVal}>{po.fpoName || '—'}</Text>
            </View>
            <View style={styles.sumItem}>
              <Text style={styles.sumLabel}>Manufacturer</Text>
              <Text style={styles.sumVal}>{po.manufacturerName || '—'}</Text>
            </View>
            <View style={styles.sumItem}>
              <Text style={styles.sumLabel}>Product & Grade</Text>
              <Text style={styles.sumVal}>{po.ingredientName}{po.grade ? ` (${po.grade})` : ''}</Text>
            </View>
            <View style={styles.sumItem}>
              <Text style={styles.sumLabel}>Ordered Quantity</Text>
              <Text style={styles.sumVal}>{formatWeight(po.quantityKg)}</Text>
            </View>
            <View style={styles.sumItem}>
              <Text style={styles.sumLabel}>Total Value</Text>
              <Text style={styles.sumValGold}>{formatINR(po.totalValue)}</Text>
            </View>
            <View style={styles.sumItem}>
              <Text style={styles.sumLabel}>Expected Delivery</Text>
              <Text style={styles.sumVal}>{po.deliveryBy}</Text>
            </View>
          </View>

          <View style={styles.addressBox}>
            <Text style={styles.sumLabel}>Delivery Location</Text>
            <Text style={styles.addressText}>{po.address || 'Not specified'}</Text>
            {requirement?.id ? (
              <Text style={styles.reqRef}>Linked Requirement: REQ #{requirement.id.slice(0, 8).toUpperCase()}</Text>
            ) : null}
          </View>

          <Button
            title="Track Live 5-Step Delivery"
            fullWidth
            onPress={() =>
              router.push({
                pathname: '/manufacturer/newDeliveryDetails',
                params: { poId: po.id },
              })
            }
          />
        </View>

        {(() => {
          const view = purchaseOrderPaymentView(
            { status: po.status, paymentStatus: po.paymentStatus, paymentTerms: po.paymentTerms },
            'manufacturer',
            razorpayAvailable
          );
          const verified = payments.filter((p) => p.status === 'PAID');
          return (
            <View style={[styles.summaryCard, WebGlassStyle.elevated(24)]}>
              <FrostedBackdrop intensity={28} variant="elevated" highlightOpacity={0.24} />
              <View style={styles.sumTop}>
                <View>
                  <Text style={styles.sumKicker}>PAYMENT</Text>
                  <Text style={styles.sumVal}>{po.poNumber || po.id}</Text>
                </View>
                {view ? <StatusBadge label={view.label} tone={view.tone === 'paid' ? 'green' : view.tone === 'cancelled' ? 'red' : 'amber'} /> : null}
              </View>
              {verified.map((p) => (
                <View key={p.id} style={styles.grid2Col}>
                  <View style={styles.sumItem}><Text style={styles.sumLabel}>Amount paid</Text><Text style={styles.sumValGold}>{formatINR(p.amount)}</Text></View>
                  <View style={styles.sumItem}><Text style={styles.sumLabel}>Supplier</Text><Text style={styles.sumVal}>{po.fpoName || '—'}</Text></View>
                  <View style={styles.sumItem}><Text style={styles.sumLabel}>Razorpay reference</Text><Text style={styles.sumVal}>{p.razorpayPaymentId || '—'}</Text></View>
                  <View style={styles.sumItem}><Text style={styles.sumLabel}>Paid on</Text><Text style={styles.sumVal}>{p.paidAt ? new Date(p.paidAt).toLocaleString('en-IN') : '—'}</Text></View>
                </View>
              ))}
              {verified.length === 0 && payments[0] && payments[0].status !== 'PAID' ? (
                <Text style={styles.addressText}>
                  {`Last payment attempt: ${payments[0].status}${payments[0].failureReason ? ` · ${payments[0].failureReason}` : ''}`}
                </Text>
              ) : null}
              {po.paymentTerms && po.paymentTerms !== 'PREPAID' && po.paymentStatus !== 'PAID' ? (
                <Text style={styles.addressText}>{`Credit terms: ${po.creditDays ?? '—'} days. Pay against the supplier's invoice.`}</Text>
              ) : null}
              {view?.canPayNow ? (
                <Button title={paying ? 'Processing payment…' : `Pay Now · ${formatINR(po.totalValue)}`} fullWidth loading={paying} onPress={handlePayNow} />
              ) : null}
              {po.status === 'AWAITING_PAYMENT' && !razorpayAvailable ? (
                <Text style={styles.addressText}>Online payment is not available right now. Ask the supplier for credit terms.</Text>
              ) : null}
              {invoices.length > 0 ? (
                <View style={styles.addressBox}>
                  <Text style={styles.sumLabel}>Invoices</Text>
                  {invoices.map((inv) => (
                    <Text key={inv.id} style={styles.addressText}>
                      {`${inv.number} · ${inv.kind === 'SUPPLEMENTARY' ? 'Supplementary' : 'Original'} · ${inv.quantity} ${inv.unit} · ${formatINR(inv.total)} · outstanding ${formatINR(inv.outstanding)} · ${inv.state.replace(/_/g, ' ')}`}
                    </Text>
                  ))}
                  {invoices.length > 1 ? (
                    <Text style={styles.reqRef}>{`Total invoiced ${formatINR(invoices.reduce((a, x) => a + x.total, 0))}`}</Text>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })()}

        <Text style={styles.sectionHeader}>8-Stage End-to-End Workflow Tracker</Text>

        <View style={styles.stagesList}>
          {stages.map((st, idx) => {
            const tone =
              st.status === 'COMPLETED'
                ? 'green'
                : st.status === 'IN_PROGRESS'
                ? 'amber'
                : 'grey';

            return (
              <View key={st.id} style={[styles.stageCard, WebGlassStyle.card(20)]}>
                <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.16} />
                <View style={styles.stageTop}>
                  <Text style={styles.stageTitle}>{st.title}</Text>
                  <StatusBadge label={st.status.replace('_', ' ')} tone={tone} />
                </View>

                <Text style={styles.stageDesc}>{st.description}</Text>

                {st.quantityLabel || st.timestamp || st.referenceId ? (
                  <View style={styles.stageMetaRow}>
                    {st.quantityLabel ? <Text style={styles.metaTag}>{st.quantityLabel}</Text> : null}
                    {st.timestamp ? <Text style={styles.metaDate}>Date: {st.timestamp}</Text> : null}
                    {st.referenceId ? <Text style={styles.metaRef}>Ref: {st.referenceId}</Text> : null}
                  </View>
                ) : null}

                {st.actionRoute ? (
                  <View style={styles.stageActionRow}>
                    <Button
                      title={st.actionLabel || 'Proceed'}
                      compact
                      onPress={() => router.push(st.actionRoute as any)}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 110 },
  loadingBox: { padding: 40, alignItems: 'center' },
  loadingText: { fontFamily: Fonts.sans, fontSize: 14, color: Burgundy.creamMuted },
  summaryCard: {
    backgroundColor: Burgundy.glassElevated,
    borderRadius: Radii.xl,
    padding: 18,
    gap: 14,
    borderWidth: 1.5,
    borderColor: Burgundy.glassBorderStrong,
    marginBottom: 20,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  sumTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  sumKicker: { fontFamily: Fonts.sansBold, fontSize: 10, letterSpacing: 1.1, color: Burgundy.goldLight },
  sumTitle: { fontFamily: Fonts.serif, fontSize: 24, color: Burgundy.cream },
  grid2Col: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  sumItem: { width: '48%', gap: 2 },
  sumLabel: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
  sumVal: { fontFamily: Fonts.sansBold, fontSize: 14, color: Burgundy.cream },
  sumValGold: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.goldLight },
  addressBox: { borderTopWidth: 1, borderTopColor: 'rgba(255, 224, 190, 0.15)', paddingTop: 10, gap: 2 },
  addressText: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamSoft },
  reqRef: { fontFamily: Fonts.sansMedium, fontSize: 11, color: Burgundy.goldLight, marginTop: 4 },
  sectionHeader: { fontFamily: Fonts.serif, fontSize: 20, color: Burgundy.cream, marginBottom: 12, marginTop: 4 },
  stagesList: { gap: 12 },
  stageCard: {
    backgroundColor: Burgundy.glass,
    borderWidth: 1,
    borderColor: Burgundy.glassBorderBright,
    borderRadius: Radii.xl,
    padding: 16,
    gap: 10,
    overflow: 'hidden',
    position: 'relative',
  },
  stageTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  stageTitle: { fontFamily: Fonts.sansBold, fontSize: 15, color: Burgundy.cream },
  stageDesc: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamSoft, lineHeight: 18 },
  stageMetaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 },
  metaTag: { fontFamily: Fonts.sansMedium, fontSize: 11, color: Burgundy.goldLight },
  metaDate: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
  metaRef: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
  stageActionRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    borderTopWidth: 1,
    borderTopColor: 'rgba(255, 224, 190, 0.15)',
    paddingTop: 10,
    marginTop: 4,
  },
});

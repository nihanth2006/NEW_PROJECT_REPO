import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Burgundy, Fonts, Radii, Shadows, WebGlassStyle } from '@/constants/theme';
import { BrandPalette } from '@/constants/newTheme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { SectionTitle } from '@/components/common/SectionTitle';
import { Button } from '@/components/common/Button';
import { newOpenRequestService } from '@/services/newOpenRequestService';
import { useAppStore } from '@/store/useAppStore';

export default function NewOpenRequestDetailsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const requestId = params.id as string;
  const showToast = useAppStore((s) => s.showToast);

  const [request, setRequest] = useState<any>(null);
  const [responses, setResponses] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!requestId) return;
    reload();
  }, [requestId]);

  const reload = () => {
    newOpenRequestService.getMyRequests().then((list) => {
      setRequest(list.find((r) => r.id === requestId));
    });
    newOpenRequestService.getResponsesForRequest(requestId).then((resList) => {
      setResponses(resList);
      setLoading(false);
    });
  };

  const handleAccept = async (offerId: string) => {
    const res = await newOpenRequestService.acceptOffer(offerId);
    if (!res.ok) {
      showToast(res.error || 'Could not accept this offer.');
      return;
    }
    showToast('Offer accepted. A purchase order was created — complete payment or agree credit terms in chat.');
    reload();
  };

  // Opens the real business conversation created when the offer was accepted.
  // The legacy /shared/chat screen is demo-only and is not used here.
  const handleOpenChat = (resp: any) => {
    const conversationId = resp?.conversation_id;
    if (!conversationId) {
      showToast('The chat for this offer is not open yet. Accept the offer first.');
      return;
    }
    router.push({
      pathname: '/manufacturer/newManufacturerChatConversation',
      params: {
        conversationId: String(conversationId),
        requestId,
        supplierId: String(resp.supplier_user_id ?? ''),
        listingId: '',
        requirementId: '',
        ingredientName: String(request?.ingredientName ?? ''),
      },
    } as any);
  };

  const handleCancel = async () => {
    await newOpenRequestService.updateRequestStatus(requestId, 'cancelled');
    showToast('Request cancelled.');
    router.back();
  };

  const handleClose = async () => {
    const res = await newOpenRequestService.updateRequestStatus(requestId, 'closed');
    if (!res.ok) {
      showToast(res.error || 'Could not close this request.');
      return;
    }
    showToast('Request closed.');
    router.back();
  };

  if (!request) {
    return (
      <BurgundyCanvas style={styles.root}>
        <TopBar title="Request Details" showBack />
        <View style={styles.centerBox}>
          <Text style={styles.errorText}>Request details not found.</Text>
          <Button title="Back" onPress={() => router.back()} />
        </View>
      </BurgundyCanvas>
    );
  }

  return (
    <BurgundyCanvas style={styles.root}>
      <TopBar title={request.ingredientName} showBack />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={[styles.card, WebGlassStyle.elevated(24)]}>
          <FrostedBackdrop intensity={28} variant="elevated" highlightOpacity={0.24} />
          <View style={styles.rowBetween}>
            <Text style={styles.catText}>{request.ingredientCategory}</Text>
            <StatusBadge label={request.status.toUpperCase()} tone={request.status === 'cancelled' || request.status === 'closed' ? 'grey' : 'green'} />
          </View>
          <Text style={styles.ingName}>{request.ingredientName}</Text>
          <Text style={styles.qtyText}>
            Required: {request.requiredQuantity} {request.unit}
          </Text>

          <View style={styles.divider} />

          <View style={styles.metaRow}>
            <Text style={styles.metaLabel}>Delivery Location:</Text>
            <Text style={styles.metaVal}>{request.deliveryLocation}</Text>
          </View>
          <View style={styles.metaRow}>
            <Text style={styles.metaLabel}>Required Date:</Text>
            <Text style={styles.metaVal}>{request.requiredDeliveryDate}</Text>
          </View>
          {request.qualityGrade && (
            <View style={styles.metaRow}>
              <Text style={styles.metaLabel}>Quality Grade:</Text>
              <Text style={styles.metaVal}>{request.qualityGrade}</Text>
            </View>
          )}
          {request.specifications && (
            <View style={styles.metaRow}>
              <Text style={styles.metaLabel}>Specifications:</Text>
              <Text style={styles.metaVal}>{request.specifications}</Text>
            </View>
          )}

          <View style={styles.actionRow}>
            <View style={{ flex: 1 }}>
              <Button title="Close Request" compact onPress={handleClose} />
            </View>
            <View style={{ flex: 1 }}>
              <Button title="Cancel Request" compact variant="secondary" onPress={handleCancel} />
            </View>
          </View>
        </View>

        <SectionTitle title={`Supplier Responses (${responses.length})`} />
        {responses.length === 0 ? (
          <View style={[styles.card, WebGlassStyle.card(20)]}>
            <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
            <Text style={styles.noRespText}>No supplier responses yet. Eligible FPOs will appear here when they respond.</Text>
          </View>
        ) : (
          <View style={styles.list}>
            {responses.map((resp) => (
              <View key={resp.id} style={[styles.respCard, WebGlassStyle.card(20)]}>
                <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
                <View style={styles.rowBetween}>
                  <Text style={styles.supplierTitle}>{resp.supplier_name || 'Supplier'}</Text>
                  <StatusBadge label={resp.status.toUpperCase()} tone="amber" />
                </View>
                <Text style={styles.msgText}>"{resp.supplier_message}"</Text>
                {resp.offered_quantity && (
                  <Text style={styles.offerText}>Offered: {resp.offered_quantity} units @ ₹{resp.offered_price ?? 'N/A'}</Text>
                )}
                {resp.status === 'submitted' && (request.status === 'open' || request.status === 'offers_received') && (
                  <Button title="Accept Offer" compact onPress={() => handleAccept(resp.id)} />
                )}
                {resp.status === 'accepted' && (
                  <Button title="Open Business Chat" compact onPress={() => handleOpenChat(resp)} />
                )}
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 116, gap: 14 },
  centerBox: { padding: 32, alignItems: 'center', gap: 12 },
  errorText: { fontFamily: Fonts.sansBold, fontSize: 14, color: BrandPalette.textDark },
  card: {
    backgroundColor: BrandPalette.white,
    borderWidth: 1,
    borderColor: BrandPalette.border,
    borderRadius: Radii.xl,
    padding: 16,
    gap: 8,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  catText: { fontFamily: Fonts.sansBold, fontSize: 10, color: BrandPalette.blue, letterSpacing: 0.8 },
  ingName: { fontFamily: Fonts.serif, fontSize: 22, color: BrandPalette.textDark },
  qtyText: { fontFamily: Fonts.sansBold, fontSize: 15, color: BrandPalette.emeraldDark },
  divider: { height: 1, backgroundColor: BrandPalette.border, marginVertical: 6 },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  metaLabel: { fontFamily: Fonts.sans, fontSize: 12, color: BrandPalette.textSecondary },
  metaVal: { fontFamily: Fonts.sansBold, fontSize: 12, color: BrandPalette.textDark, textAlign: 'right', flex: 1, marginLeft: 12 },
  actionRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  noRespText: { fontFamily: Fonts.sans, fontSize: 12, color: BrandPalette.textSecondary, textAlign: 'center', padding: 10 },
  list: { gap: 10 },
  respCard: {
    backgroundColor: BrandPalette.white,
    borderWidth: 1,
    borderColor: BrandPalette.border,
    borderRadius: Radii.xl,
    padding: 15,
    gap: 8,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  supplierTitle: { fontFamily: Fonts.sansBold, fontSize: 13, color: BrandPalette.blue },
  msgText: { fontFamily: Fonts.sans, fontSize: 13, color: BrandPalette.textDark, fontStyle: 'italic' },
  offerText: { fontFamily: Fonts.sansBold, fontSize: 12, color: BrandPalette.emeraldDark },
});

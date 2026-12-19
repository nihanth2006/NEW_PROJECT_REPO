import { Stack } from 'expo-router';
import { SupplierThemePalette } from '@/components/common/newSupplierThemeCanvas';
import { useProtectedRoleGuard } from '@/services/newAuthSecurityGuard';

export default function SupplierLayout() {
  useProtectedRoleGuard('supplier');

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: SupplierThemePalette.creamBase },
      }}
    >
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="newSupplierHubDashboard" />
      <Stack.Screen name="newAddIngredient" />
      <Stack.Screen name="newGodowns" />
      <Stack.Screen name="newSupplierChatInbox" />
      <Stack.Screen name="newIncomingRequests" />
      <Stack.Screen name="newIncomingRequestDetails" />
      <Stack.Screen name="newDirectManufacturerChat" />
      <Stack.Screen name="publish-raw-material" />
      <Stack.Screen name="incoming-requests" />
      <Stack.Screen name="quotations" />
      <Stack.Screen name="quotation/[id]" />
      <Stack.Screen name="order/[id]" />
      <Stack.Screen name="dispatch/[id]" />
      <Stack.Screen name="newDeliveryDetails" />
      <Stack.Screen name="quality" />
      <Stack.Screen name="quality-certificates/[id]" />
      <Stack.Screen name="invoices" />
      <Stack.Screen name="analytics" />
      <Stack.Screen name="profile" />
      <Stack.Screen name="newVerificationStatus" />
      <Stack.Screen name="newSupplierOrderDetail" />
      <Stack.Screen name="newManageDelivery" />
      <Stack.Screen name="newSupplierInvoices" />
      <Stack.Screen name="newSupplierProfile" />
      <Stack.Screen name="newFpoProfile" />
      <Stack.Screen name="newSupplierQuality" />
      <Stack.Screen name="newSupplierAuditLogs" />
      <Stack.Screen name="newSupplierSettings" />
      <Stack.Screen name="newSupplierQuotations" />
      <Stack.Screen name="newGodownDetail" />
    </Stack>
  );
}

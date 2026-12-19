import { useEffect } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';

// Legacy dispatch route: dispatch is now part of the shipment workflow (Manage delivery). Redirect to the order,
// where shipments are started and managed.
export default function LegacyDispatchRedirect() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  useEffect(() => { router.replace({ pathname: '/supplier/order/[id]', params: { id: String(id) } } as any); }, [id, router]);
  return null;
}

import { useEffect } from 'react';
import { useRouter } from 'expo-router';
import { useAppStore } from '@/store/useAppStore';

// Legacy shared chat screen. It showed demo conversations and a demo purchase order, so it is retired.
// Business chat now lives in the real conversation inbox for each role. Redirect there.
export default function LegacySharedChatRedirect() {
  const router = useRouter();
  const role = useAppStore((s) => s.role);
  useEffect(() => {
    router.replace(
      (role === 'supplier' ? '/supplier/newSupplierChatInbox' : '/manufacturer/newManufacturerChatInbox') as any
    );
  }, [role, router]);
  return null;
}

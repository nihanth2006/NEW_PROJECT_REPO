import { useEffect } from 'react';
import { useRouter } from 'expo-router';
import { useAppStore } from '@/store/useAppStore';

// Legacy shared conversations list (demo data). Replaced by the real business chat inbox for each role.
export default function LegacySharedConversationsRedirect() {
  const router = useRouter();
  const role = useAppStore((s) => s.role);
  useEffect(() => {
    router.replace(
      (role === 'supplier' ? '/supplier/newSupplierChatInbox' : '/manufacturer/newManufacturerChatInbox') as any
    );
  }, [role, router]);
  return null;
}

import { useEffect } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';

// Legacy quotation route: negotiation and quotation cards live in the shared Business Chat. Redirect to the quotation list.
export default function LegacyQuotationRedirect() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  useEffect(() => { router.replace('/supplier/quotations' as any); }, [id, router]);
  return null;
}

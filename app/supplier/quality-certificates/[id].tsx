import { useEffect } from 'react';
import { useRouter } from 'expo-router';

// Legacy certificate route: it displayed locally invented sample records. Redirect to the real quality documents screen.
export default function LegacyQualityCertificateRedirect() {
  const router = useRouter();
  useEffect(() => { router.replace('/supplier/quality' as any); }, [router]);
  return null;
}

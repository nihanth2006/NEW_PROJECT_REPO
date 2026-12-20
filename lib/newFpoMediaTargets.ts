// Storage routing for supplier uploads. Pure module (no Supabase client) so the access rule is testable.
//
// product-photos        -> public marketplace bucket (product images shown to approved manufacturers).
// quality-certificates  -> PRIVATE supplier-documents bucket, read through short-lived signed URLs only.
//                          Certificates are business documents and must never get a public URL.

export type FpoMediaFolder = 'product-photos' | 'quality-certificates';

export interface FpoMediaTarget {
  bucket: 'fpo-marketplace-media' | 'supplier-documents';
  access: 'public' | 'signed';
  /** Lifetime for signed URLs (seconds). Unused for public access. */
  signedUrlTtlSeconds: number;
}

export const SIGNED_CERTIFICATE_URL_TTL_SECONDS = 60 * 10;

export function fpoMediaTarget(folder: FpoMediaFolder): FpoMediaTarget {
  if (folder === 'quality-certificates') {
    return {
      bucket: 'supplier-documents',
      access: 'signed',
      signedUrlTtlSeconds: SIGNED_CERTIFICATE_URL_TTL_SECONDS,
    };
  }
  return {
    bucket: 'fpo-marketplace-media',
    access: 'public',
    signedUrlTtlSeconds: 0,
  };
}

/** Object path rule shared by both buckets: <supplier uid>/<folder>/<file>. */
export function fpoMediaObjectPath(userId: string, folder: FpoMediaFolder, safeName: string, nowMs: number): string {
  return `${userId}/${folder}/${nowMs}-${safeName}`;
}

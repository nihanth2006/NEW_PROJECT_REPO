import { Platform } from 'react-native';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import { ProductImageRecord } from '@/types';
import { fpoMediaObjectPath, fpoMediaTarget } from '@/lib/newFpoMediaTargets';
import { pickNativeFile } from '@/lib/newNativeFilePicker';
import { contentMatchesAccept } from '@/lib/newFileAcceptRules';
import { detectBinaryFileKind } from '@/services/newBusinessChatRules';

export interface PickedLocalFile {
  name: string;
  mimeType: string;
  size: number;
  blob: Blob;
  previewUri: string;
}

export interface UploadedStorageResult {
  bucket: 'customer-uploads' | 'product-images';
  path: string;
  url: string;
  fileName: string;
  sizeLabel: string;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'upload.bin';
}

function formatSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const NATIVE_BYTES = '__newNativeBytes';

/** Native picks carry raw bytes (React Native Blobs cannot be uploaded reliably); web picks are real Files. */
function nativeBlobLike(bytes: Uint8Array, mimeType: string): Blob {
  return { size: bytes.length, type: mimeType, [NATIVE_BYTES]: bytes } as unknown as Blob;
}

/** Body for supabase.storage.upload: the File on web, an ArrayBuffer of the picked bytes on iOS/Android. */
function toUploadBody(file: Blob): Blob | ArrayBuffer {
  const bytes: Uint8Array | undefined = (file as any)?.[NATIVE_BYTES];
  if (!bytes) return file;
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export interface PickLocalFileResult {
  file: PickedLocalFile | null;
  cancelled?: boolean;
  error?: string;
}

/**
 * Picks one file on web (browser chooser) or iOS/Android (system document picker), then checks size and the
 * file's ACTUAL content (magic bytes) against `accept` for PDF/JPG/PNG/WEBP. Returns an error message instead of
 * a file when the content is not what it claims to be.
 */
export async function pickLocalFileResult(accept = 'image/*', maxBytes = 10 * 1024 * 1024): Promise<PickLocalFileResult> {
  if (Platform.OS !== 'web') {
    const res = await pickNativeFile(accept, maxBytes);
    if (!res.ok) return { file: null, cancelled: res.cancelled, error: res.error };
    const f = res.file;
    return { file: { name: f.name, mimeType: f.mimeType, size: f.size, blob: nativeBlobLike(f.bytes, f.mimeType), previewUri: f.uri } };
  }
  const picked = await pickLocalFile(accept);
  if (!picked) return { file: null, cancelled: true };
  if (picked.size <= 0) return { file: null, error: 'The selected file is empty.' };
  if (picked.size > maxBytes) return { file: null, error: `"${picked.name}" is larger than the ${Math.round(maxBytes / (1024 * 1024))} MB limit.` };
  try {
    const head = new Uint8Array(await picked.blob.slice(0, 16).arrayBuffer());
    const detected = detectBinaryFileKind(head);
    if (!detected) return { file: null, error: 'Only real PDF, JPG, PNG or WEBP files can be uploaded.' };
    if (!contentMatchesAccept(detected.mime, accept)) return { file: null, error: `This file is a ${detected.ext.toUpperCase()}, which is not accepted here.` };
    return { file: { ...picked, mimeType: detected.mime } };
  } catch {
    return { file: null, error: 'Unable to read the selected file.' };
  }
}

/**
 * Opens the browser file picker cleanly on Expo Web without modifying screen layout; on iOS/Android it opens the
 * system document picker (validated). Returns null if cancelled or invalid — use pickLocalFileResult for the reason.
 */
export function pickLocalFile(accept = 'image/*'): Promise<PickedLocalFile | null> {
  if (Platform.OS !== 'web') {
    return pickLocalFileResult(accept).then((r) => r.file);
  }
  if (typeof document === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    let settled = false;

    const cleanup = () => {
      if (input.parentNode) input.parentNode.removeChild(input);
    };

    input.onchange = () => {
      settled = true;
      const file = input.files?.[0];
      cleanup();
      if (!file) {
        resolve(null);
        return;
      }
      const previewUri = URL.createObjectURL(file);
      resolve({
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        blob: file,
        previewUri,
      });
    };

    input.oncancel = () => {
      settled = true;
      cleanup();
      resolve(null);
    };

    document.body.appendChild(input);
    input.click();

    setTimeout(() => {
      if (!settled && input.parentNode) {
        // Leave input only until selection or focus return
      }
    }, 60000);
  });
}

export async function uploadCustomerMedia(params: {
  folder: 'returns' | 'complaints' | 'chat' | 'avatars';
  file: Blob;
  fileName: string;
  mimeType: string;
}): Promise<{ data: UploadedStorageResult | null; error?: string }> {
  if (!isSupabaseConfigured() || !supabase) {
    return { data: null, error: 'Supabase is not configured' };
  }
  const { data: userRes } = await supabase.auth.getUser();
  const userId = userRes.user?.id;
  if (!userId) {
    return { data: null, error: 'Sign in required to upload files' };
  }

  const validationErr = validateManufacturerFile({
    name: params.fileName,
    mimeType: params.mimeType,
    size: params.file.size,
  });
  if (validationErr) {
    return { data: null, error: validationErr };
  }

  const safeName = sanitizeFileName(params.fileName);
  const path = `${userId}/${params.folder}/${Date.now()}-${safeName}`;

  const { error: uploadErr } = await supabase.storage
    .from('customer-uploads')
    .upload(path, toUploadBody(params.file), {
      contentType: params.mimeType,
      upsert: false,
    });

  if (uploadErr) {
    return { data: null, error: uploadErr.message };
  }

  const { data: signedData, error: signErr } = await supabase.storage
    .from('customer-uploads')
    .createSignedUrl(path, 60 * 60 * 24 * 7);

  if (signErr || !signedData?.signedUrl) {
    return { data: null, error: signErr?.message ?? 'Unable to generate file URL' };
  }

  return {
    data: {
      bucket: 'customer-uploads',
      path,
      url: signedData.signedUrl,
      fileName: params.fileName,
      sizeLabel: formatSizeLabel(params.file.size),
    },
  };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Unable to read image file'));
    };
    reader.onerror = () => reject(new Error('Unable to read image file'));
    reader.readAsDataURL(blob);
  });
}

async function compressAvatarForWeb(
  picked: PickedLocalFile
): Promise<{ blob: Blob; dataUrl: string; mimeType: string; fileName: string }> {
  if (Platform.OS !== 'web' || typeof document === 'undefined' || typeof Image === 'undefined') {
    const dataUrl = await blobToDataUrl(picked.blob);
    return {
      blob: picked.blob,
      dataUrl,
      mimeType: picked.mimeType || 'image/jpeg',
      fileName: picked.name || 'avatar.jpg',
    };
  }
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to decode selected image'));
      el.src = picked.previewUri;
    });
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');

    const minSide = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const sx = Math.max(0, ((img.naturalWidth || img.width) - minSide) / 2);
    const sy = Math.max(0, ((img.naturalHeight || img.height) - minSide) / 2);
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
    const compressedBlob = await new Promise<Blob>((resolve) => {
      canvas.toBlob((b) => resolve(b ?? picked.blob), 'image/jpeg', 0.84);
    });
    return {
      blob: compressedBlob,
      dataUrl,
      mimeType: 'image/jpeg',
      fileName: 'profile-avatar.jpg',
    };
  } catch {
    const dataUrl = await blobToDataUrl(picked.blob);
    return {
      blob: picked.blob,
      dataUrl,
      mimeType: picked.mimeType || 'image/jpeg',
      fileName: picked.name || 'avatar.jpg',
    };
  }
}

/**
 * Uploads a personal profile photo to Supabase Storage when authenticated,
 * falling back cleanly to a compact JPEG data URL for offline/demo sessions.
 */
export async function uploadCustomerAvatarPhoto(
  picked: PickedLocalFile
): Promise<{ url: string | null; error?: string }> {
  try {
    const prepared = await compressAvatarForWeb(picked);
    const uploaded = await uploadCustomerMedia({
      folder: 'avatars',
      file: prepared.blob,
      fileName: prepared.fileName,
      mimeType: prepared.mimeType,
    });
    if (uploaded.data?.url) {
      return { url: uploaded.data.url };
    }
    return { url: prepared.dataUrl };
  } catch (err) {
    return {
      url: null,
      error: err instanceof Error ? err.message : 'Unable to process profile photo',
    };
  }
}

export async function createSignedCustomerUploadUrl(
  path: string,
  expiresInSeconds = 60 * 60 * 24
): Promise<string | null> {
  if (!isSupabaseConfigured() || !supabase) return null;
  const { data, error } = await supabase.storage
    .from('customer-uploads')
    .createSignedUrl(path, expiresInSeconds);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

export async function uploadProductImageAsAdmin(params: {
  productId: string;
  file: Blob;
  fileName: string;
  mimeType: string;
  label?: string;
  sortOrder?: number;
  isPrimary?: boolean;
}): Promise<{ record: ProductImageRecord | null; error?: string }> {
  if (!isSupabaseConfigured() || !supabase) {
    return { record: null, error: 'Supabase is not configured' };
  }
  const safeName = sanitizeFileName(params.fileName);
  const path = `${params.productId}/${Date.now()}-${safeName}`;

  const { error: uploadErr } = await supabase.storage
    .from('product-images')
    .upload(path, toUploadBody(params.file), {
      contentType: params.mimeType,
      upsert: false,
    });

  if (uploadErr) {
    return { record: null, error: uploadErr.message };
  }

  const { data: pub } = supabase.storage.from('product-images').getPublicUrl(path);
  const { data: inserted, error: dbErr } = await supabase
    .from('product_images')
    .insert({
      product_id: params.productId,
      image_url: pub.publicUrl,
      label: params.label ?? 'Product jar',
      sort_order: params.sortOrder ?? 0,
      is_primary: Boolean(params.isPrimary),
    })
    .select('*')
    .single();

  if (dbErr || !inserted) {
    return { record: null, error: dbErr?.message ?? 'Unable to save product image metadata' };
  }

  return {
    record: {
      id: inserted.id,
      productId: inserted.product_id,
      imageUrl: inserted.image_url,
      label: inserted.label,
      sortOrder: Number(inserted.sort_order),
      isPrimary: Boolean(inserted.is_primary),
    },
  };
}

export const MANUFACTURER_DOC_ALLOWED_MIMES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const MANUFACTURER_DOC_MAX_BYTES = 10 * 1024 * 1024; // 10 MB

export function validateManufacturerFile(file: {
  name: string;
  mimeType: string;
  size: number;
}): string | null {
  const lower = file.name.toLowerCase();
  const mimeAllowed =
    MANUFACTURER_DOC_ALLOWED_MIMES.includes(file.mimeType as any) ||
    /\.(pdf|jpe?g|png|webp)$/.test(lower);
  if (!mimeAllowed) {
    return 'Only PDF, JPG, PNG, or WEBP files are accepted';
  }
  if (file.size <= 0) {
    return 'Selected file is empty';
  }
  if (file.size > MANUFACTURER_DOC_MAX_BYTES) {
    return 'File exceeds the 10 MB maximum size limit';
  }
  return null;
}

export async function uploadManufacturerDocument(params: {
  docType: string;
  file: Blob;
  fileName: string;
  mimeType: string;
  manufacturerId?: string;
}): Promise<{
  data: {
    bucket: 'manufacturer-documents';
    path: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    sizeLabel: string;
  } | null;
  error?: string;
}> {
  if (!isSupabaseConfigured() || !supabase) {
    return { data: null, error: 'Supabase is not configured' };
  }

  const validationErr = validateManufacturerFile({
    name: params.fileName,
    mimeType: params.mimeType,
    size: params.file.size,
  });
  if (validationErr) {
    return { data: null, error: validationErr };
  }

  const { data: userRes } = await supabase.auth.getUser();
  const ownerId = params.manufacturerId || userRes.user?.id;
  if (!ownerId) {
    return { data: null, error: 'Authenticated session required to upload verification documents' };
  }

  const safeDocType = sanitizeFileName(params.docType).replace(/\./g, '_');
  const safeName = sanitizeFileName(params.fileName);
  const path = `${ownerId}/${safeDocType}/${Date.now()}-${safeName}`;

  const { error: uploadErr } = await supabase.storage
    .from('manufacturer-documents')
    .upload(path, toUploadBody(params.file), {
      contentType: params.mimeType || 'application/octet-stream',
      upsert: false,
    });

  if (uploadErr) {
    return { data: null, error: uploadErr.message };
  }

  return {
    data: {
      bucket: 'manufacturer-documents',
      path,
      fileName: params.fileName,
      mimeType: params.mimeType || 'application/octet-stream',
      sizeBytes: params.file.size,
      sizeLabel: formatSizeLabel(params.file.size),
    },
  };
}

export async function createSignedManufacturerDocUrl(
  path: string,
  expiresInSeconds = 60 * 15
): Promise<{ url: string | null; error?: string }> {
  if (!isSupabaseConfigured() || !supabase) {
    return { url: null, error: 'Supabase is not configured' };
  }
  const { data, error } = await supabase.storage
    .from('manufacturer-documents')
    .createSignedUrl(path, expiresInSeconds);
  if (error || !data?.signedUrl) {
    return { url: null, error: error?.message ?? 'Unable to create document preview URL' };
  }
  return { url: data.signedUrl };
}

/**
 * Supplier verification documents (private `supplier-documents` bucket).
 * Path: <auth.uid()>/<doc_type>/<timestamp>-<file>. Storage RLS only accepts the
 * signed-in supplier's own folder while the application is editable.
 */
export async function uploadSupplierDocument(params: {
  docType: string;
  file: Blob;
  fileName: string;
  mimeType: string;
}): Promise<{
  data: {
    bucket: 'supplier-documents';
    path: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    sizeLabel: string;
  } | null;
  error?: string;
}> {
  if (!isSupabaseConfigured() || !supabase) {
    return { data: null, error: 'Supabase is not configured' };
  }

  const validationErr = validateManufacturerFile({
    name: params.fileName,
    mimeType: params.mimeType,
    size: params.file.size,
  });
  if (validationErr) {
    return { data: null, error: validationErr };
  }

  const { data: userRes } = await supabase.auth.getUser();
  const ownerId = userRes.user?.id;
  if (!ownerId) {
    return { data: null, error: 'Authenticated session required to upload verification documents' };
  }

  const safeDocType = sanitizeFileName(params.docType).replace(/\./g, '_');
  const safeName = sanitizeFileName(params.fileName);
  const path = `${ownerId}/${safeDocType}/${Date.now()}-${safeName}`;

  const { error: uploadErr } = await supabase.storage
    .from('supplier-documents')
    .upload(path, toUploadBody(params.file), {
      contentType: params.mimeType || 'application/octet-stream',
      upsert: false,
    });
  if (uploadErr) {
    return { data: null, error: uploadErr.message };
  }

  return {
    data: {
      bucket: 'supplier-documents',
      path,
      fileName: params.fileName,
      mimeType: params.mimeType || 'application/octet-stream',
      sizeBytes: params.file.size,
      sizeLabel: formatSizeLabel(params.file.size),
    },
  };
}

export async function createSignedSupplierDocUrl(
  path: string,
  expiresInSeconds = 60 * 15
): Promise<{ url: string | null; error?: string }> {
  if (!isSupabaseConfigured() || !supabase) {
    return { url: null, error: 'Supabase is not configured' };
  }
  const { data, error } = await supabase.storage
    .from('supplier-documents')
    .createSignedUrl(path, expiresInSeconds);
  if (error || !data?.signedUrl) {
    return { url: null, error: error?.message ?? 'Unable to create document preview URL' };
  }
  return { url: data.signedUrl };
}

export async function uploadFpoMarketplaceMedia(params: {
  folder: 'product-photos' | 'quality-certificates';
  file: Blob;
  fileName: string;
  mimeType: string;
}): Promise<{
  data: {
    name: string;
    path: string;
    url: string;
    mimeType: string;
    sizeLabel: string;
  } | null;
  error?: string;
}> {
  if (!isSupabaseConfigured() || !supabase) {
    return { data: null, error: 'Supabase is not configured' };
  }

  const lower = params.fileName.toLowerCase();
  if (params.folder === 'product-photos') {
    const isImage =
      ['image/jpeg', 'image/png', 'image/webp'].includes(params.mimeType) ||
      /\.(jpe?g|png|webp)$/.test(lower);
    if (!isImage) {
      return { data: null, error: 'Product photos must be JPG, PNG, or WEBP images' };
    }
    if (params.file.size <= 0 || params.file.size > MANUFACTURER_DOC_MAX_BYTES) {
      return { data: null, error: 'Image must be non-empty and under 10 MB' };
    }
  } else {
    const validationErr = validateManufacturerFile({
      name: params.fileName,
      mimeType: params.mimeType,
      size: params.file.size,
    });
    if (validationErr) {
      return { data: null, error: validationErr };
    }
  }

  const { data: userRes } = await supabase.auth.getUser();
  const userId = userRes.user?.id;
  if (!userId) {
    return { data: null, error: 'Authenticated supplier session required to upload files' };
  }

  const safeName = sanitizeFileName(params.fileName);
  const target = fpoMediaTarget(params.folder);
  const path = fpoMediaObjectPath(userId, params.folder, safeName, Date.now());

  const { error: uploadErr } = await supabase.storage
    .from(target.bucket)
    .upload(path, toUploadBody(params.file), {
      contentType: params.mimeType || 'application/octet-stream',
      upsert: false,
    });

  if (uploadErr) {
    return { data: null, error: uploadErr.message };
  }

  // Private business documents (certificates) get a short-lived signed URL only; never a public URL.
  let url: string;
  if (target.access === 'signed') {
    const { data: signed, error: signErr } = await supabase.storage
      .from(target.bucket)
      .createSignedUrl(path, target.signedUrlTtlSeconds);
    if (signErr || !signed?.signedUrl) {
      return { data: null, error: signErr?.message || 'Unable to create a secure link for this document.' };
    }
    url = signed.signedUrl;
  } else {
    const { data: pub } = supabase.storage.from(target.bucket).getPublicUrl(path);
    url = pub.publicUrl;
  }

  return {
    data: {
      name: params.fileName,
      path,
      url,
      mimeType: params.mimeType || 'application/octet-stream',
      sizeLabel: formatSizeLabel(params.file.size),
    },
  };
}

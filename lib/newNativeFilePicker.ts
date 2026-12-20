// PicklePro · native (iOS/Android) file picking for supplier documents, quality certificates and chat
// attachments. Uses the Expo document picker (system file chooser), reads the file's bytes, and checks
// the ACTUAL content (magic bytes) — a renamed HTML/EXE file is refused even if it says ".pdf".
// The web flow is untouched: callers use this only when Platform.OS !== 'web'.
import * as DocumentPicker from 'expo-document-picker';
import { detectBinaryFileKind } from '@/services/newBusinessChatRules';
import { acceptToMimeTypes, contentMatchesAccept } from '@/lib/newFileAcceptRules';

export { acceptToMimeTypes, contentMatchesAccept };

export interface NativePickedFile {
  name: string;
  /** MIME type detected from the file content (never trusted from the extension). */
  mimeType: string;
  kind: 'image' | 'pdf';
  size: number;
  bytes: Uint8Array;
  uri: string;
}

export type NativePickResult =
  | { ok: true; file: NativePickedFile }
  | { ok: false; cancelled?: boolean; error?: string };

export async function pickNativeFile(accept: string, maxBytes: number): Promise<NativePickResult> {
  let res: DocumentPicker.DocumentPickerResult;
  try {
    res = await DocumentPicker.getDocumentAsync({ type: acceptToMimeTypes(accept), multiple: false, copyToCacheDirectory: true });
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to open the file picker.' };
  }
  if (res.canceled || !res.assets?.[0]) return { ok: false, cancelled: true };
  const asset = res.assets[0];
  if (typeof asset.size === 'number' && asset.size > maxBytes) {
    return { ok: false, error: `"${asset.name}" is larger than the ${Math.round(maxBytes / (1024 * 1024))} MB limit.` };
  }
  let bytes: Uint8Array;
  try {
    const buf = await (await fetch(asset.uri)).arrayBuffer();
    bytes = new Uint8Array(buf);
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to read the selected file.' };
  }
  if (bytes.length === 0) return { ok: false, error: 'The selected file is empty.' };
  if (bytes.length > maxBytes) {
    return { ok: false, error: `"${asset.name}" is larger than the ${Math.round(maxBytes / (1024 * 1024))} MB limit.` };
  }
  const detected = detectBinaryFileKind(bytes);
  if (!detected) return { ok: false, error: 'Only real PDF, JPG, PNG or WEBP files can be uploaded.' };
  if (!contentMatchesAccept(detected.mime, accept)) {
    return { ok: false, error: `This file is a ${detected.ext.toUpperCase()}, which is not accepted here.` };
  }
  const base = String(asset.name || 'upload').replace(/\.[a-z0-9]+$/i, '');
  return {
    ok: true,
    file: { name: `${base}.${detected.ext}`, mimeType: detected.mime, kind: detected.kind, size: bytes.length, bytes, uri: asset.uri },
  };
}

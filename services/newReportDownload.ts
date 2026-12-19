// Browser/native delivery of generated reports. Web downloads a file; native shares CSV text (XLSX needs a web browser).
import { Platform, Share } from 'react-native';

export async function newDeliverReport(
  filename: string,
  format: 'csv' | 'xlsx',
  payload: string | Uint8Array,
): Promise<{ ok: boolean; error?: string }> {
  const canDownload = Platform.OS === 'web' && typeof document !== 'undefined' && typeof Blob !== 'undefined';
  if (canDownload) {
    const type = format === 'csv' ? 'text/csv;charset=utf-8;' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const blob = new Blob([payload as BlobPart], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true };
  }
  if (format === 'xlsx') return { ok: false, error: 'Excel files can be downloaded from the web app. Use CSV on this device.' };
  try { await Share.share({ message: String(payload), title: filename }); return { ok: true }; }
  catch { return { ok: false, error: 'Sharing was cancelled.' }; }
}

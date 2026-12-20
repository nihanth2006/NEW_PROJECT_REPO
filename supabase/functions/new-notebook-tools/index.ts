// PicklePro · new-notebook-tools — notebook digitisation (image / camera / PDF).
// Actions: create_pdf_session, update_pdf_session, notebook_ocr.
// OCR needs GEMINI_API_KEY (server-side secret). Without it the function answers an honest 503;
// it never fabricates extracted rows.
import { getAdminClient, handleError, HttpError, json, preflight, readBody, requireUser, callRpc, isApprovedManufacturer } from '../_shared/newEdgeCommon.ts';

const MAX_BYTES = 20 * 1024 * 1024;
const IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'];

function b64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/^data:[^;]+;base64,/, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function sniff(bytes: Uint8Array): 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'application/pdf';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length > 12 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

const PROMPT = `You are reading ONE page of a handwritten or printed sales notebook/register for a pickle manufacturer.
Return ONLY JSON: {"registerTitle":string,"detectedColumns":string[],"reportedTotalQty":string,"reportedTotalSales":string,"notes":string,
"entries":[{"serialNo":string,"date":"YYYY-MM-DD or empty if unreadable","productName":string,"quantity":number,"unit":string,"unitPrice":number,"totalAmount":number,"customerName":string,"remarks":string,
"confidence":"High"|"Medium"|"Low","fieldConfidence":{"date":"High|Medium|Low","productName":"..","quantity":"..","unitPrice":"..","totalAmount":".."}}]}.
Rules: never guess unreadable values — leave dates empty and mark that field Low. Do not invent rows. Use Low when handwriting is ambiguous.`;

Deno.serve(async (req) => {
  const pf = preflight(req);
  if (pf) return pf;
  try {
    const { user, userClient } = await requireUser(req);
    const body = await readBody(req);
    const admin = getAdminClient();
    const action = String(body.action ?? '');

    // Approval is enforced inside the RPCs (new_mfg_manufacturer_info); OCR is gated below.
    if (action === 'notebook_ocr' && !(await isApprovedManufacturer(admin, user.id))) throw new HttpError(403, 'Only approved manufacturers can digitise notebooks.');

    if (action === 'create_pdf_session') {
      const total = Number(body.totalPages ?? 1);
      let storagePath: string | null = null;
      if (typeof body.base64Pdf === 'string' && body.base64Pdf.length > 0) {
        const bytes = b64ToBytes(body.base64Pdf);
        if (bytes.length > MAX_BYTES) throw new HttpError(413, 'PDF is larger than 20 MB.');
        if (sniff(bytes) !== 'application/pdf') throw new HttpError(400, 'The uploaded file is not a valid PDF.');
        storagePath = `${user.id}/${crypto.randomUUID()}.pdf`;
        const { error } = await admin.storage.from('new-notebook-uploads').upload(storagePath, bytes, { contentType: 'application/pdf' });
        if (error) throw new HttpError(500, 'Could not store the PDF.');
      }
      const id = await callRpc<string>(userClient, 'new_notebook_session_create', {
        p_source_type: 'PDF', p_file_name: String(body.fileName ?? 'notebook.pdf'), p_total_pages: total, p_storage_path: storagePath,
      });
      return json(200, { ok: true, sessionId: id, storagePath, storedInSupabase: Boolean(storagePath) });
    }

    if (action === 'update_pdf_session') {
      const map: Record<string, string> = { processing: 'PROCESSING', completed: 'COMPLETED', completed_with_errors: 'COMPLETED_WITH_ERRORS', failed: 'FAILED' };
      await callRpc(userClient, 'new_notebook_session_update', {
        p_session_id: String(body.sessionId), p_completed: Number(body.completedPages ?? 0), p_failed: Number(body.failedPages ?? 0),
        p_extracted: Number(body.extractedRecordCount ?? 0), p_review: Number(body.reviewRequiredCount ?? 0),
        p_status: map[String(body.processingStatus ?? 'processing')] ?? 'PROCESSING', p_page_results: Array.isArray(body.pageResults) ? body.pageResults : [],
      });
      return json(200, { ok: true });
    }

    if (action === 'notebook_ocr') {
      const key = Deno.env.get('GEMINI_API_KEY');
      if (!key) {
        return json(503, { ok: false, code: 'OCR_NOT_CONFIGURED', error: 'Notebook OCR is not configured on the server (GEMINI_API_KEY is missing). You can still enter sales manually.' });
      }
      if (typeof body.base64Data !== 'string' || !body.base64Data) throw new HttpError(400, 'No image data supplied.');
      const bytes = b64ToBytes(body.base64Data);
      if (bytes.length > MAX_BYTES) throw new HttpError(413, 'File is larger than 20 MB.');
      const mime = sniff(bytes);
      if (!mime) throw new HttpError(400, 'Unsupported file. Use a JPEG, PNG or WebP image (PDF pages are rendered to images first).');
      if (mime === 'application/pdf' || !IMAGE_MIME.includes(mime)) throw new HttpError(400, 'Send one rendered page image per OCR request.');
      // GEMINI_MODEL (optional secret) wins; otherwise try current models in order. Google retires models, so a 404 falls through to the next one.
      const candidates = [Deno.env.get('GEMINI_MODEL'), 'gemini-3.8-flash', 'gemini-2.5-flash'].filter((m): m is string => Boolean(m));
      const requestBody = JSON.stringify({
        contents: [{ parts: [{ text: PROMPT }, { inline_data: { mime_type: mime, data: String(body.base64Data).replace(/^data:[^;]+;base64,/, '') } }] }],
        generationConfig: { response_mime_type: 'application/json', temperature: 0 },
      });
      let model = candidates[0];
      let res: Response = new Response(null, { status: 404 });
      for (const m of candidates) {
        model = m;
        res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: requestBody,
        });
        if (res.status !== 404) break;
        console.error('Gemini model unavailable, trying next', { model: m });
      }
      if (!res.ok) {
        // Surface WHY the provider refused (status + provider message only; the API key is never logged or returned).
        let providerMessage = '';
        try { providerMessage = String((await res.json())?.error?.message ?? '').slice(0, 300); } catch { /* non-JSON error body */ }
        console.error('Gemini OCR request failed', { status: res.status, model, providerMessage });
        const code = res.status === 400 && /api key/i.test(providerMessage) ? 'OCR_KEY_REJECTED'
          : res.status === 401 || res.status === 403 ? 'OCR_KEY_REJECTED'
          : res.status === 404 ? 'OCR_MODEL_UNAVAILABLE'
          : res.status === 429 ? 'OCR_QUOTA_EXCEEDED' : 'OCR_PROVIDER_ERROR';
        throw new HttpError(502, 'The OCR service could not read this page. Try again or enter the sales manually.', { code, providerStatus: res.status, providerMessage });
      }
      const out = await res.json();
      const text = out?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      let parsed: any;
      try { parsed = JSON.parse(text); } catch { throw new HttpError(502, 'The OCR service returned an unreadable result.'); }
      const entries = (Array.isArray(parsed.entries) ? parsed.entries : []).map((e: any, i: number) => {
        const lowField = e.fieldConfidence && Object.values(e.fieldConfidence).some((v) => String(v).toLowerCase() === 'low');
        const conf = ['High', 'Medium', 'Low'].includes(e.confidence) ? e.confidence : 'Low';
        const date = /^\d{4}-\d{2}-\d{2}$/.test(String(e.date ?? '')) ? String(e.date) : '';
        return {
          id: `ocr-${Date.now()}-${i}`, serialNo: String(e.serialNo ?? ''), date, month: date ? date.slice(0, 7) : '',
          productName: String(e.productName ?? '').trim(), quantity: Number(e.quantity) || 0, unit: String(e.unit ?? 'kg') || 'kg',
          unitPrice: Number(e.unitPrice) || 0, totalAmount: Number(e.totalAmount) || 0, customerName: String(e.customerName ?? ''), remarks: String(e.remarks ?? ''),
          confidence: lowField && conf === 'High' ? 'Medium' : conf, fieldConfidence: e.fieldConfidence ?? {},
          extractionStatus: conf === 'High' && !lowField && date ? 'Verified' : 'Needs Review',
        };
      });
      return json(200, {
        ok: true, registerTitle: String(parsed.registerTitle ?? ''), detectedColumns: Array.isArray(parsed.detectedColumns) ? parsed.detectedColumns : [],
        reportedTotalQty: String(parsed.reportedTotalQty ?? ''), reportedTotalSales: String(parsed.reportedTotalSales ?? ''), notes: String(parsed.notes ?? ''), entries,
      });
    }

    throw new HttpError(400, 'Unknown action.');
  } catch (err) {
    return handleError(err);
  }
});

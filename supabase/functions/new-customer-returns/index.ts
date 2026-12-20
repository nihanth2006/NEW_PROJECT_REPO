// PicklePro · new-customer-returns Edge Function
// Customers: list/create returns for their own DELIVERED items (window, duplicate and ownership checks are enforced
// again inside new_create_return). Manufacturers/admins: list + review. Approval of a prepaid item requests a real
// Razorpay refund; the return only becomes COMPLETED when the provider confirms the refund.
import { HttpError, callRpc, getAdminClient, handleError, hasRole, isApprovedManufacturer, json, preflight, readBody, requireUser } from '../_shared/newEdgeCommon.ts';
import { processRefund } from '../_shared/newRazorpay.ts';

const authenticateRequestUser = requireUser;
const BUCKET = 'customer-uploads';

/** Accepts only a Supabase Storage URL/path inside the caller's own folder of the customer-uploads bucket. */
function extractOwnImagePath(image: unknown, callerId: string): string | null {
  const raw = String(image ?? '').trim();
  if (!raw) return null;
  const lowerImg = raw.toLowerCase();
  let path = raw;
  if (lowerImg.startsWith("https://")) {
    const projectHost = new URL(Deno.env.get('SUPABASE_URL') ?? 'https://invalid').host;
    const url = new URL(raw);
    if (url.host !== projectHost) throw new HttpError(400, 'Images must be uploaded through the app.');
    const m = url.pathname.match(/\/storage\/v1\/object\/(?:sign|public|authenticated)\/customer-uploads\/(.+)$/);
    if (!m) throw new HttpError(400, 'Images must be uploaded through the app.');
    path = decodeURIComponent(m[1]);
  } else if (lowerImg.startsWith('http')) {
    throw new HttpError(400, 'Images must be uploaded through the app.');
  }
  if (!path.startsWith(`${callerId}/`) || path.includes('..')) throw new HttpError(403, 'Invalid image reference.');
  return path;
}

async function withSignedImages(admin: ReturnType<typeof getAdminClient>, rows: any[]) {
  return Promise.all(rows.map(async (r) => {
    let image = r.image ?? undefined;
    if (r.image_path) {
      const { data } = await admin.storage.from(BUCKET).createSignedUrl(r.image_path, 60 * 60);
      image = data?.signedUrl ?? image;
    }
    return {
      id: r.id, orderId: r.order_id, productId: r.product_id, productName: r.product_name, reason: r.reason, notes: r.notes,
      status: r.status, createdAt: r.created_at, image, reviewNote: r.review_note ?? null, reviewedAt: r.reviewed_at ?? null,
      refundAmount: r.refund_amount ?? null, refundId: r.refund_id ?? null,
    };
  }));
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    const body = await readBody(req);
    const action = String(body.action ?? '');
    const { user, userClient } = await authenticateRequestUser(req);
    const callerId = user.id;
    const admin = getAdminClient();

    if (action === 'list') {
      const { data, error } = await userClient.from('customer_returns').select('*').eq("user_id", callerId).order('created_at', { ascending: false });
      if (error) throw new HttpError(500, 'Unable to load return requests.');
      return json(200, { ok: true, returns: await withSignedImages(admin, data ?? []) });
    }

    if (action === 'create') {
      const imagePath = extractOwnImagePath(body.image, callerId);
      if (imagePath) {
        const folder = imagePath.split('/').slice(0, -1).join('/');
        const name = imagePath.split('/').pop() ?? '';
        const { data: listed } = await admin.storage.from(BUCKET).list(folder, { search: name, limit: 5 });
        if (!(listed ?? []).some((o) => o.name === name)) throw new HttpError(400, 'Uploaded image was not found.');
      }
      try {
        const result = await callRpc(userClient, 'new_create_return', {
          p_payload: {
            orderId: String(body.orderId ?? ''),
            productId: body.productId ?? null,
            productName: String(body.productName ?? ''),
            reason: String(body.reason ?? ''),
            notes: String(body.notes ?? ''),
            imagePath,
          },
        });
        return json(200, result);
      } catch (err) {
        if (err instanceof HttpError && (err.extra as any)?.code === '23505') {
          return json(409, { ok: false, duplicate: true, error: err.message });
        }
        throw err;
      }
    }

    if (action === 'manufacturer_list') {
      const isAdmin = await hasRole(admin, callerId, ['verification_admin', 'super_admin']);
      if (!isAdmin && !(await isApprovedManufacturer(admin, callerId))) throw new HttpError(403, 'Not allowed.');
      let q = admin.from('customer_returns').select('*').order('created_at', { ascending: false }).limit(300);
      if (!isAdmin) q = q.eq('manufacturer_id', callerId);
      const { data } = await q;
      // Customer identity is not exposed to manufacturers: order + item context only.
      return json(200, { ok: true, returns: await withSignedImages(admin, data ?? []) });
    }

    if (action === 'review') {
      const result = await callRpc(userClient, 'new_review_return', {
        p_return_id: String(body.returnId ?? ''), p_decision: String(body.decision ?? '').toUpperCase(), p_note: body.note ?? null,
      });
      let refund = null;
      if (result.refundId) refund = await processRefund(admin, String(result.refundId));
      return json(200, { ...result, refund });
    }

    throw new HttpError(400, 'Unknown action.');
  } catch (err) {
    return handleError(err);
  }
});

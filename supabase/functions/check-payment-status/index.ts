// PicklePro · check-payment-status (Razorpay Test Mode). Name kept for the existing frontend (documented exception).
// Reconciles an order with Razorpay's own record (e.g. app closed before verify, UPI delayed). Read-mostly: only
// provider-confirmed states are written, through the same SQL functions as verify/webhook.
import { HttpError, fetchOrderViewAsCaller, getAdminClient, handleError, hasRole, json, preflight, readBody, requireUser } from '../_shared/newEdgeCommon.ts';
import { applyProviderPayment, razorpayConfig, razorpayFetch } from '../_shared/newRazorpay.ts';

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    const { user } = await requireUser(req);
    const admin = getAdminClient();
    const body = await readBody(req);
    const orderId = String(body.orderId ?? '');
    const rzpId = String(body.razorpayOrderId ?? '');
    if (!orderId && !rzpId) throw new HttpError(400, 'orderId or razorpayOrderId is required.');

    let q = admin.from('customer_orders').select('*');
    q = orderId ? q.eq('id', orderId) : q.eq('razorpay_order_id', rzpId);
    const { data: order } = await q.maybeSingle();
    const isAdmin = body.scope === 'admin' && (await hasRole(admin, user.id, ['verification_admin', 'super_admin']));
    if (!order || (order.user_id !== user.id && !isAdmin)) throw new HttpError(404, 'Order not found.');

    let paymentStatus = String(order.payment_status);
    let razorpayPaymentId = order.razorpay_payment_id ?? '';
    let message: string | undefined;

    if (order.payment_method === 'Razorpay' && order.razorpay_order_id && !['PAID', 'REFUNDED', 'PARTIALLY_REFUNDED', 'REFUND_PENDING'].includes(paymentStatus)) {
      if (!razorpayConfig()) {
        message = 'Online payment is not configured on the server yet, so the provider could not be checked.';
      } else {
        const list = await razorpayFetch<{ items?: any[] }>(`/orders/${encodeURIComponent(order.razorpay_order_id)}/payments`);
        const items = list.items ?? [];
        const pick = items.find((p) => p.status === 'captured') ?? items.find((p) => p.status === 'authorized') ?? items[0];
        if (pick) {
          const result = await applyProviderPayment(admin, order.razorpay_order_id, pick, 'status_check', false);
          paymentStatus = result.paymentStatus;
          razorpayPaymentId = pick.id;
          message = result.message;
        } else {
          message = 'No payment attempt has reached Razorpay for this order yet.';
        }
      }
    }

    const { data: fresh } = await admin.from('customer_orders').select('*').eq('id', order.id).single();
    const managed = await fetchOrderViewAsCaller(req, order.id);
    const finalStatus = String(fresh?.payment_status ?? paymentStatus);
    return json(200, {
      ok: true,
      orderId: order.id,
      paymentStatus: finalStatus,
      razorpayPaymentId,
      message: message ?? (finalStatus === 'PAID' ? 'Payment confirmed by Razorpay.' : `Payment status is ${finalStatus}.`),
      order: managed ?? null,
    });
  } catch (err) {
    return handleError(err);
  }
});

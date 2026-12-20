// PicklePro · verify-payment (Razorpay Test Mode). Name kept for the existing frontend (documented exception).
// The checkout callback is NOT trusted on its own: the signature is verified with the key secret AND the payment is
// fetched from Razorpay; only a provider-reported 'captured' payment for the exact order amount marks it PAID.
import { HttpError, fetchOrderViewAsCaller, getAdminClient, handleError, json, preflight, readBody, requireUser } from '../_shared/newEdgeCommon.ts';
import { applyProviderPayment, razorpayFetch, requireRazorpay, verifyCheckoutSignature } from '../_shared/newRazorpay.ts';

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    const { user } = await requireUser(req);
    const { keySecret } = requireRazorpay();
    const admin = getAdminClient();
    const body = await readBody(req);
    const razorpayOrderId = String(body.razorpay_order_id ?? '');
    const razorpayPaymentId = String(body.razorpay_payment_id ?? '');
    const signature = String(body.razorpay_signature ?? '');

    const { data: order } = await admin.from('customer_orders').select('id,user_id').eq('razorpay_order_id', razorpayOrderId).maybeSingle();
    if (!order || order.user_id !== user.id) throw new HttpError(404, 'Order not found.');

    if (!(await verifyCheckoutSignature(razorpayOrderId, razorpayPaymentId, signature, keySecret))) {
      await admin.from('new_payment_events').insert({
        order_id: order.id, source: 'verify', event: 'SIGNATURE_INVALID', detail: { razorpayPaymentId },
      });
      throw new HttpError(400, 'Payment signature verification failed.', { code: 'SIGNATURE_INVALID' });
    }

    const payment = await razorpayFetch(`/payments/${encodeURIComponent(razorpayPaymentId)}`);
    const result = await applyProviderPayment(admin, razorpayOrderId, payment, 'verify', true);
    const managed = await fetchOrderViewAsCaller(req, order.id);
    if (result.paymentStatus !== 'PAID') {
      return json(result.paymentStatus === 'FAILED' ? 402 : 409, {
        ok: false,
        orderId: order.id,
        paymentStatus: result.paymentStatus,
        error: result.message ?? `Payment is ${result.paymentStatus}. It is not confirmed as captured yet.`,
        order: managed ?? null,
      });
    }
    return json(200, { ok: true, orderId: order.id, paymentStatus: 'PAID', order: managed ?? null });
  } catch (err) {
    return handleError(err);
  }
});

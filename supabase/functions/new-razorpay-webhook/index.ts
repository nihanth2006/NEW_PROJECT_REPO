// PicklePro · new-razorpay-webhook (deploy with verify_jwt = false; Razorpay cannot send a Supabase JWT).
// Authenticity = HMAC-SHA256 of the raw body with RAZORPAY_WEBHOOK_SECRET. Idempotent by x-razorpay-event-id:
// an event already processed is acknowledged without re-applying; one that failed earlier is retried.
import { getAdminClient, json, preflight } from '../_shared/newEdgeCommon.ts';
import { applyProviderPayment, verifyWebhookSignature } from '../_shared/newRazorpay.ts';

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== 'POST') return json(405, { ok: false, error: 'Method not allowed.' });
  const secret = Deno.env.get('RAZORPAY_WEBHOOK_SECRET') ?? '';
  if (!secret) return json(503, { ok: false, error: 'Webhook secret is not configured.' });

  const raw = await req.text();
  const signature = req.headers.get('x-razorpay-signature') ?? '';
  if (!(await verifyWebhookSignature(raw, signature, secret))) {
    return json(401, { ok: false, error: 'Invalid signature.' });
  }
  let event: any;
  try { event = JSON.parse(raw); } catch { return json(400, { ok: false, error: 'Invalid JSON.' }); }
  const admin = getAdminClient();
  const eventId = req.headers.get('x-razorpay-event-id') || `${event.event}:${event.payload?.payment?.entity?.id ?? event.payload?.refund?.entity?.id ?? ''}:${event.created_at ?? ''}`;

  const { data: existing } = await admin.from('new_razorpay_webhook_events').select('event_id,processed_at').eq('event_id', eventId).maybeSingle();
  if (existing?.processed_at) return json(200, { ok: true, duplicate: true });
  if (!existing) {
    const { error: insErr } = await admin.from('new_razorpay_webhook_events').insert({
      event_id: eventId, event_type: String(event.event ?? ''), signature_valid: true, payload: event,
    });
    if (insErr && insErr.code === '23505') return json(200, { ok: true, duplicate: true });
  }

  try {
    const type = String(event.event ?? '');
    const payment = event.payload?.payment?.entity;
    const refund = event.payload?.refund?.entity;
    if (payment && ['payment.captured', 'payment.authorized', 'payment.failed', 'order.paid'].includes(type)) {
      const { data: b2b } = await admin.from('new_supplier_payment_requests').select('id,amount_paise,status').eq('razorpay_order_id', payment.order_id).maybeSingle();
      if (b2b) {
        // Supplier purchase-order payment: PAID only for a captured payment of the exact amount.
        if ((type === 'payment.captured' || type === 'order.paid') && payment.status === 'captured' && Number(payment.amount) === Number(b2b.amount_paise)) {
          const { error } = await admin.rpc('new_b2b_payment_mark_paid', {
            p_payment_request_id: b2b.id, p_razorpay_order_id: String(payment.order_id),
            p_razorpay_payment_id: String(payment.id), p_amount_paise: Number(payment.amount),
            p_method: String(payment.method ?? ''), p_source: 'razorpay_webhook', p_webhook_event_id: eventId,
          });
          if (error) throw new Error(error.message);
        } else if (type === 'payment.failed') {
          const { error } = await admin.rpc('new_b2b_payment_mark_failed', {
            p_payment_request_id: b2b.id, p_reason: String(payment.error_description ?? 'Payment failed'),
            p_cancelled_only: false, p_source: 'razorpay_webhook', p_actor: null,
          });
          if (error) throw new Error(error.message);
        }
      } else {
        const { data: known } = await admin.from('customer_orders').select('id').eq('razorpay_order_id', payment.order_id).maybeSingle();
        if (known) await applyProviderPayment(admin, String(payment.order_id), payment, 'webhook', false);
      }
    } else if (refund && (type === 'refund.processed' || type === 'refund.failed')) {
      let refundId = refund.notes?.refund_id as string | undefined;
      if (!refundId) {
        const { data } = await admin.from('new_refunds').select('id').eq('razorpay_refund_id', refund.id).maybeSingle();
        refundId = data?.id;
      }
      if (refundId) {
        const { error } = await admin.rpc('new_record_refund_result', {
          p_refund_id: refundId,
          p_status: type === 'refund.processed' ? 'PROCESSED' : 'FAILED',
          p_razorpay_refund_id: refund.id,
          p_failure: type === 'refund.failed' ? 'Razorpay reported refund.failed' : null,
        });
        if (error) throw new Error(error.message);
      }
    }
    await admin.from('new_razorpay_webhook_events').update({ processed_at: new Date().toISOString(), processing_error: null }).eq('event_id', eventId);
    return json(200, { ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await admin.from('new_razorpay_webhook_events').update({ processing_error: message.slice(0, 500) }).eq('event_id', eventId);
    return json(500, { ok: false, error: 'Processing failed; Razorpay will retry.' });
  }
});

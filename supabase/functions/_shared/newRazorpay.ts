// PicklePro · Razorpay (Test Mode) server-side helpers. Secrets come ONLY from Edge Function secrets:
//   RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET
// The key secret is never returned to clients; only the public key id is.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { HttpError } from './newEdgeCommon.ts';

const API = 'https://api.razorpay.com/v1';

export function razorpayConfig(): { keyId: string; keySecret: string } | null {
  const keyId = Deno.env.get('RAZORPAY_KEY_ID') ?? '';
  const keySecret = Deno.env.get('RAZORPAY_KEY_SECRET') ?? '';
  if (!keyId || !keySecret) return null;
  return { keyId, keySecret };
}

export function requireRazorpay(): { keyId: string; keySecret: string } {
  const cfg = razorpayConfig();
  if (!cfg) {
    throw new HttpError(503, 'Online payment is not configured yet. Please choose Cash on Delivery.', {
      code: 'RAZORPAY_NOT_CONFIGURED',
    });
  }
  return cfg;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Checkout signature: HMAC_SHA256(order_id + "|" + payment_id, key_secret). */
export async function verifyCheckoutSignature(orderId: string, paymentId: string, signature: string, keySecret: string) {
  if (!orderId || !paymentId || !signature) return false;
  return timingSafeEqual(await hmacHex(keySecret, `${orderId}|${paymentId}`), signature.toLowerCase());
}

/** Webhook signature: HMAC_SHA256(raw_body, webhook_secret). */
export async function verifyWebhookSignature(rawBody: string, signature: string, webhookSecret: string) {
  if (!signature || !webhookSecret) return false;
  return timingSafeEqual(await hmacHex(webhookSecret, rawBody), signature.toLowerCase());
}

export async function razorpayFetch<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const { keyId, keySecret } = requireRazorpay();
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`,
      'Content-Type': 'application/json',
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let parsed: any = {};
  try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
  if (!res.ok) {
    const description = parsed?.error?.description ?? `Razorpay request failed (${res.status}).`;
    throw new HttpError(res.status >= 500 ? 502 : 400, description, { provider: 'razorpay', providerStatus: res.status });
  }
  return parsed as T;
}

/**
 * Processes a refund row that the database created (new_request_refund). Idempotent:
 *  - claims the row atomically (new_claim_refund), so two workers never refund twice;
 *  - before creating, looks for an existing provider refund carrying notes.refund_id = our id;
 *  - records PROCESSED only with the provider's refund id (status 'processed'); otherwise leaves it PROCESSING
 *    for the webhook (refund.processed) to finalise. Never claims success without provider confirmation.
 */
export async function processRefund(admin: SupabaseClient, refundId: string): Promise<{ status: string; razorpayRefundId?: string; error?: string }> {
  if (!razorpayConfig()) return { status: 'PENDING', error: 'RAZORPAY_NOT_CONFIGURED' };
  const { data: claim, error: claimError } = await admin.rpc('new_claim_refund', { p_refund_id: refundId });
  if (claimError) return { status: 'PENDING', error: claimError.message };
  if (!claim?.ok) return { status: 'SKIPPED', error: String(claim?.reason ?? 'not_claimable') };
  const paymentId = String(claim.razorpayPaymentId ?? '');
  if (!paymentId) {
    await admin.rpc('new_record_refund_result', { p_refund_id: refundId, p_status: 'FAILED', p_razorpay_refund_id: null, p_failure: 'No captured Razorpay payment' });
    return { status: 'FAILED', error: 'No captured Razorpay payment' };
  }
  try {
    const existing = await razorpayFetch<{ items?: any[] }>(`/payments/${encodeURIComponent(paymentId)}/refunds?count=100`);
    let refund = (existing.items ?? []).find((r) => r?.notes?.refund_id === refundId);
    if (!refund) {
      refund = await razorpayFetch(`/payments/${encodeURIComponent(paymentId)}/refund`, {
        method: 'POST',
        body: {
          amount: Number(claim.amountPaise),
          speed: 'normal',
          receipt: `rf_${refundId.replace(/-/g, '').slice(0, 30)}`,
          notes: { refund_id: refundId, order_id: String(claim.orderId ?? '') },
        },
      });
    }
    const providerStatus = String(refund?.status ?? '');
    if (providerStatus === 'processed') {
      await admin.rpc('new_record_refund_result', { p_refund_id: refundId, p_status: 'PROCESSED', p_razorpay_refund_id: refund.id, p_failure: null });
      return { status: 'PROCESSED', razorpayRefundId: refund.id };
    }
    if (providerStatus === 'failed') {
      await admin.rpc('new_record_refund_result', { p_refund_id: refundId, p_status: 'FAILED', p_razorpay_refund_id: refund.id, p_failure: 'Razorpay reported the refund as failed' });
      return { status: 'FAILED', razorpayRefundId: refund.id };
    }
    await admin.rpc('new_record_refund_result', { p_refund_id: refundId, p_status: 'PROCESSING', p_razorpay_refund_id: refund.id, p_failure: null });
    return { status: 'PROCESSING', razorpayRefundId: refund.id };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await admin.rpc('new_record_refund_result', { p_refund_id: refundId, p_status: 'FAILED', p_razorpay_refund_id: null, p_failure: message.slice(0, 300) });
    return { status: 'FAILED', error: message };
  }
}

/** Processes every refund still PENDING for an order (e.g. right after a cancel/reject/return approval). */
export async function processPendingRefundsForOrder(admin: SupabaseClient, orderId: string) {
  const { data } = await admin.from('new_refunds').select('id').eq('order_id', orderId).eq('status', 'PENDING');
  const results = [];
  for (const row of data ?? []) {
    results.push({ id: row.id, ...(await processRefund(admin, row.id)) });
  }
  return results;
}

/**
 * Applies a Razorpay payment entity that was fetched from (or signed by) the provider.
 *  - captured  -> new_mark_order_paid (amount re-checked in SQL; late capture on a cancelled order -> refund)
 *  - authorized-> captured here only while the order is still awaiting payment, else recorded as AUTHORIZED
 *                 (Razorpay auto-refunds uncaptured authorizations)
 *  - failed    -> new_mark_payment_state FAILED
 * Returns the resulting payment status; never reports PAID unless the provider reported 'captured'.
 */
export async function applyProviderPayment(
  admin: SupabaseClient,
  razorpayOrderId: string,
  payment: any,
  source: string,
  signatureVerified: boolean,
): Promise<{ paymentStatus: string; orderId?: string; refund?: unknown; message?: string }> {
  if (!payment || String(payment.order_id ?? '') !== razorpayOrderId) {
    throw new HttpError(400, 'Payment does not belong to this order.');
  }
  let entity = payment;
  if (entity.status === 'authorized') {
    const { data: order } = await admin.from('customer_orders').select('id,awaiting_payment,total,status').eq('razorpay_order_id', razorpayOrderId).maybeSingle();
    if (order?.awaiting_payment && Number(order.total) * 100 === Number(entity.amount)) {
      try {
        entity = await razorpayFetch(`/payments/${encodeURIComponent(entity.id)}/capture`, {
          method: 'POST', body: { amount: Number(entity.amount), currency: entity.currency ?? 'INR' },
        });
      } catch (err) {
        // Capture may race with auto-capture; re-read the authoritative state.
        entity = await razorpayFetch(`/payments/${encodeURIComponent(entity.id)}`);
        if (entity.status !== 'captured') throw err;
      }
    }
  }
  if (entity.status === 'captured') {
    const { data, error } = await admin.rpc('new_mark_order_paid', {
      p_razorpay_order_id: razorpayOrderId, p_razorpay_payment_id: entity.id, p_amount_paise: Number(entity.amount),
      p_method: entity.method ?? null, p_source: source, p_signature_verified: signatureVerified,
    });
    if (error) throw new HttpError(409, error.message);
    let refund: unknown = null;
    if (data?.refundId) refund = await processRefund(admin, String(data.refundId));
    return {
      paymentStatus: String(data?.paymentStatus ?? 'PAID'),
      orderId: data?.orderId,
      refund,
      message: data?.orderCancelled ? 'Payment arrived after this order expired, so a refund has been started.' : undefined,
    };
  }
  if (entity.status === 'authorized' || entity.status === 'failed') {
    const state = entity.status === 'authorized' ? 'AUTHORIZED' : 'FAILED';
    const { data, error } = await admin.rpc('new_mark_payment_state', {
      p_razorpay_order_id: razorpayOrderId, p_state: state, p_razorpay_payment_id: entity.id,
      p_error_code: entity.error_code ?? null, p_error_description: entity.error_description ?? null,
      p_method: entity.method ?? null, p_source: source,
    });
    if (error) throw new HttpError(409, error.message);
    return { paymentStatus: String(data?.paymentStatus ?? state), orderId: data?.orderId };
  }
  return { paymentStatus: String(entity.status ?? 'created').toUpperCase() };
}

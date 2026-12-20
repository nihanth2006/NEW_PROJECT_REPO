// PicklePro · new-b2b-payments — manufacturer → supplier purchase-order payments (platform Razorpay account).
// One function, many actions (body.action):
//   data            party of the conversation: eligible POs, payment requests, history, Razorpay config state
//   create          supplier: creates a Razorpay order server-side for the PO total (paise) and a chat payment card
//   cancel          supplier: cancels an unpaid request
//   checkout_config manufacturer: public key id + Razorpay order id for Checkout (never the secret)
//   verify          manufacturer: HMAC signature + Razorpay Payments API capture check, then marks PAID
//   mark_failed     party: records checkout dismissal/failure (reconciles with Razorpay first)
//   status          party: reconciles with Razorpay (captured payment => PAID)
//   pay_now         manufacturer: one-tap "Pay Now" on an accepted quotation / AWAITING_PAYMENT purchase order.
//                   Reuses the open request (idempotent), else creates a Razorpay order for the PO total and opens
//                   a request; returns the Checkout config. Never marks anything paid (only verify/status do).
// Amounts are ALWAYS derived from the purchase order in the database; the client amount is ignored.
// A request is marked PAID only after signature verification + captured status + amount/order match.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  HttpError,
  callRpc,
  getAdminClient,
  handleError,
  json,
  preflight,
  readBody,
  requireUser,
} from '../_shared/newEdgeCommon.ts';
import { razorpayConfig, razorpayFetch, requireRazorpay, verifyCheckoutSignature } from '../_shared/newRazorpay.ts';

function razorpayMode(): 'test' | 'live' | 'unconfigured' {
  const cfg = razorpayConfig();
  if (!cfg) return 'unconfigured';
  return cfg.keyId.startsWith('rzp_live_') ? 'live' : 'test';
}

function requireB2bRazorpay() {
  if (!razorpayConfig()) {
    throw new HttpError(503, 'Online supplier payments are not configured yet (Razorpay keys missing). Use credit terms or try later.', {
      code: 'RAZORPAY_NOT_CONFIGURED',
    });
  }
  return requireRazorpay();
}

export function mapRequest(r: any) {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    purchaseOrderId: r.purchase_order_id,
    supplierUserId: r.supplier_user_id,
    supplierName: r.supplier_name,
    manufacturerUserId: r.manufacturer_user_id,
    manufacturerName: r.manufacturer_name,
    productName: r.product_name,
    quantity: Number(r.quantity),
    unit: r.unit,
    agreedAmountInr: Number(r.agreed_amount_inr),
    amountPaise: Number(r.amount_paise),
    currency: 'INR',
    description: r.description,
    remarks: r.remarks,
    razorpayMode: r.razorpay_mode,
    razorpayOrderId: r.razorpay_order_id,
    razorpayPaymentId: r.razorpay_payment_id,
    razorpaySignatureVerified: Boolean(r.razorpay_signature_verified),
    razorpayQrCodeId: r.razorpay_qr_code_id,
    razorpayQrImageUrl: r.razorpay_qr_image_url,
    paymentMethod: r.payment_method,
    status: r.status,
    failureReason: r.failure_reason,
    chatMessageId: r.chat_message_id,
    expiresAt: r.expires_at,
    paidAt: r.paid_at,
    cancelledAt: r.cancelled_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapHistory(h: any) {
  return {
    id: String(h.id),
    paymentRequestId: h.payment_request_id,
    purchaseOrderId: h.purchase_order_id,
    conversationId: h.conversation_id,
    supplierUserId: h.supplier_user_id,
    manufacturerUserId: h.manufacturer_user_id,
    amountInr: Number(h.amount_inr),
    amountPaise: Number(h.amount_paise),
    currency: 'INR',
    razorpayOrderId: h.razorpay_order_id,
    razorpayPaymentId: h.razorpay_payment_id,
    paymentStatus: h.payment_status,
    eventSource: h.event_source,
    webhookEventId: h.webhook_event_id,
    failureReason: h.failure_reason,
    createdAt: h.created_at,
    paidAt: h.paid_at,
  };
}

async function loadRequestAsParty(admin: SupabaseClient, id: string, userId: string) {
  if (!id) throw new HttpError(400, 'paymentRequestId is required.');
  const { data, error } = await admin.from('new_supplier_payment_requests').select('*').eq('id', id).maybeSingle();
  if (error) throw new HttpError(500, 'Unable to load payment request.');
  if (!data || ![data.manufacturer_user_id, data.supplier_user_id].includes(userId)) {
    throw new HttpError(404, 'Payment request not found.');
  }
  return data;
}

/** Looks at Razorpay for a captured payment on the request's order; marks PAID only on an exact match. */
async function reconcile(admin: SupabaseClient, reqRow: any, source: 'status_reconcile' | 'checkout_verify') {
  if (!razorpayConfig() || reqRow.status === 'PAID') return { row: reqRow, paid: reqRow.status === 'PAID' };
  const payments = await razorpayFetch<{ items?: any[] }>(`/orders/${encodeURIComponent(reqRow.razorpay_order_id)}/payments`);
  const captured = (payments.items ?? []).find(
    (p) => p?.status === 'captured' && Number(p.amount) === Number(reqRow.amount_paise) && p.currency === 'INR'
  );
  if (!captured) return { row: reqRow, paid: false };
  const row = await callRpc(admin, 'new_b2b_payment_mark_paid', {
    p_payment_request_id: reqRow.id,
    p_razorpay_order_id: reqRow.razorpay_order_id,
    p_razorpay_payment_id: String(captured.id),
    p_amount_paise: Number(captured.amount),
    p_method: String(captured.method ?? ''),
    p_source: source,
    p_webhook_event_id: null,
  });
  return { row, paid: row?.status === 'PAID' };
}

const ACTIVE_UNPAID = ['CREATED', 'PENDING'];

function checkoutPayload(row: any, keyId: string) {
  return {
    keyId,
    razorpayOrderId: row.razorpay_order_id,
    amountPaise: Number(row.amount_paise),
    orderId: row.purchase_order_id,
    supplierName: row.supplier_name,
    description: row.description,
  };
}

async function findActiveRequest(admin: SupabaseClient, poId: string) {
  const { data } = await admin
    .from('new_supplier_payment_requests')
    .select('*')
    .eq('purchase_order_id', poId)
    .in('status', ['CREATED', 'PENDING', 'AUTHORIZED', 'PAID'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ?? null;
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    const { user, userClient } = await requireUser(req);
    const body = await readBody(req);
    const action = String(body.action ?? '');
    const admin = getAdminClient();

    switch (action) {
      case 'data': {
        const conversationId = String(body.conversationId ?? '');
        if (!conversationId) throw new HttpError(400, 'conversationId is required.');
        // RLS (user client) proves the caller is a participant.
        const { data: conv } = await userClient.from('new_business_conversations').select('id').eq('id', conversationId).maybeSingle();
        if (!conv) throw new HttpError(404, 'Conversation not found.');
        let poQuery = userClient.from('new_purchase_orders').select('*').eq('conversation_id', conversationId).order('created_at', { ascending: false });
        let reqQuery = userClient.from('new_supplier_payment_requests').select('*').eq('conversation_id', conversationId).order('created_at', { ascending: false });
        let histQuery = userClient.from('new_supplier_payment_history').select('*').eq('conversation_id', conversationId).order('created_at', { ascending: false }).limit(200);
        if (body.orderId) {
          poQuery = poQuery.eq('id', String(body.orderId));
          reqQuery = reqQuery.eq('purchase_order_id', String(body.orderId));
          histQuery = histQuery.eq('purchase_order_id', String(body.orderId));
        }
        const [{ data: pos }, { data: reqs }, { data: hist }] = await Promise.all([poQuery, reqQuery, histQuery]);
        const active = new Map<string, string>();
        for (const r of reqs ?? []) {
          if (['CREATED', 'PENDING', 'AUTHORIZED', 'PAID'].includes(r.status) && !active.has(r.purchase_order_id)) active.set(r.purchase_order_id, r.id);
        }
        const orders = (pos ?? [])
          .filter((p: any) => p.status === 'AWAITING_PAYMENT' && p.payment_status === 'UNPAID')
          .map((p: any) => ({
            id: p.id,
            poNumber: p.po_number,
            productName: p.material_name,
            quantity: Number(p.quantity),
            unit: p.unit,
            pricePerUnit: Number(p.price_per_unit),
            totalValue: Number(p.total_amount),
            status: p.status,
            paymentStatus: p.payment_status,
            createdAt: p.created_at,
            hasActivePaymentRequest: active.has(p.id),
            activePaymentRequestId: active.get(p.id) ?? null,
          }));
        return json(200, {
          ok: true,
          orders,
          purchaseOrders: pos ?? [],
          paymentRequests: (reqs ?? []).map(mapRequest),
          history: (hist ?? []).map(mapHistory),
          razorpayConfigured: razorpayMode() !== 'unconfigured',
          razorpayMode: razorpayMode(),
        });
      }

      case 'create': {
        const poId = String(body.orderId ?? body.purchaseOrderId ?? '');
        if (!poId) throw new HttpError(400, 'orderId (purchase order id) is required.');
        const check = await callRpc<any>(admin, 'new_b2b_payment_check', { p_purchase_order_id: poId, p_supplier_user_id: user.id });
        if (!check?.ok) throw new HttpError(409, String(check?.error ?? 'Purchase order is not payable.'));
        if (body.conversationId && String(body.conversationId) !== String(check.conversationId)) {
          throw new HttpError(400, 'Purchase order does not belong to this conversation.');
        }
        requireB2bRazorpay();
        const amountPaise = Number(check.amountPaise);
        if (!Number.isInteger(amountPaise) || amountPaise < 100) throw new HttpError(400, 'Invalid purchase order amount.');
        const order = await razorpayFetch<{ id: string; amount: number }>('/orders', {
          method: 'POST',
          body: {
            amount: amountPaise,
            currency: 'INR',
            receipt: String(check.poNumber).slice(0, 40),
            payment_capture: 1,
            notes: { scope: 'b2b', purchase_order_id: poId, po_number: String(check.poNumber) },
          },
        });
        if (!order?.id || Number(order.amount) !== amountPaise) throw new HttpError(502, 'Razorpay returned an unexpected order.');
        const row = await callRpc(admin, 'new_b2b_payment_register', {
          p_purchase_order_id: poId,
          p_supplier_user_id: user.id,
          p_razorpay_order_id: order.id,
          p_mode: razorpayMode() === 'live' ? 'live' : 'test',
          p_description: String(body.description ?? '').slice(0, 255),
          p_remarks: body.remarks ? String(body.remarks).slice(0, 500) : null,
        });
        const { data: msg } = await admin.from('new_business_messages').select('*').eq('id', (row as any).chat_message_id).maybeSingle();
        return json(200, { ok: true, paymentRequest: mapRequest(row), message: msg ?? null });
      }

      case 'cancel': {
        const row = await callRpc(admin, 'new_b2b_payment_cancel', {
          p_payment_request_id: String(body.paymentRequestId ?? ''),
          p_supplier_user_id: user.id,
          p_reason: String(body.reason ?? 'Cancelled by supplier').slice(0, 300),
        });
        return json(200, { ok: true, paymentRequest: mapRequest(row) });
      }

      case 'checkout_config': {
        const row = await loadRequestAsParty(admin, String(body.paymentRequestId ?? ''), user.id);
        if (row.manufacturer_user_id !== user.id) throw new HttpError(403, 'Only the buying manufacturer can pay this request.');
        if (!['CREATED', 'PENDING'].includes(row.status)) throw new HttpError(409, `Payment request is ${row.status}.`);
        if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) throw new HttpError(409, 'Payment request has expired.');
        const { keyId } = requireB2bRazorpay();
        return json(200, {
          ok: true,
          keyId,
          razorpayOrderId: row.razorpay_order_id,
          amountPaise: Number(row.amount_paise),
          orderId: row.purchase_order_id,
          supplierName: row.supplier_name,
          description: row.description,
        });
      }

      case 'verify': {
        const row = await loadRequestAsParty(admin, String(body.paymentRequestId ?? ''), user.id);
        if (row.manufacturer_user_id !== user.id) throw new HttpError(403, 'Only the buying manufacturer can verify this payment.');
        const { keySecret } = requireB2bRazorpay();
        const orderId = String(body.razorpay_order_id ?? '');
        const paymentId = String(body.razorpay_payment_id ?? '');
        const signature = String(body.razorpay_signature ?? '');
        if (orderId !== row.razorpay_order_id) throw new HttpError(400, 'Razorpay order does not match this payment request.');
        if (!(await verifyCheckoutSignature(orderId, paymentId, signature, keySecret))) {
          throw new HttpError(400, 'Payment signature verification failed. Order was NOT marked paid.');
        }
        const payment = await razorpayFetch<any>(`/payments/${encodeURIComponent(paymentId)}`);
        if (payment?.order_id !== row.razorpay_order_id || Number(payment?.amount) !== Number(row.amount_paise) || payment?.currency !== 'INR') {
          throw new HttpError(400, 'Payment details do not match the payment request. Order was NOT marked paid.');
        }
        if (payment.status !== 'captured') {
          return json(202, {
            ok: false,
            error: `Payment is ${payment.status}; it will be confirmed when Razorpay captures it.`,
            paymentRequest: mapRequest(row),
            orderPaymentStatus: 'UNPAID',
          });
        }
        const paid = await callRpc(admin, 'new_b2b_payment_mark_paid', {
          p_payment_request_id: row.id,
          p_razorpay_order_id: row.razorpay_order_id,
          p_razorpay_payment_id: paymentId,
          p_amount_paise: Number(payment.amount),
          p_method: String(payment.method ?? ''),
          p_source: 'checkout_verify',
          p_webhook_event_id: null,
        });
        return json(200, { ok: true, paymentRequest: mapRequest(paid), orderPaymentStatus: 'PAID' });
      }

      case 'mark_failed': {
        const row = await loadRequestAsParty(admin, String(body.paymentRequestId ?? ''), user.id);
        const cancelledOnly = Boolean(body.cancelledOnly);
        if (!cancelledOnly) {
          const rec = await reconcile(admin, row, 'status_reconcile').catch(() => ({ row, paid: false }));
          if (rec.paid) return json(200, { ok: true, reconciledToPaid: true, paymentRequest: mapRequest(rec.row) });
        }
        const updated = await callRpc(admin, 'new_b2b_payment_mark_failed', {
          p_payment_request_id: row.id,
          p_reason: String(body.reason ?? (cancelledOnly ? 'Checkout closed' : 'Payment failed')).slice(0, 300),
          p_cancelled_only: cancelledOnly,
          p_source: 'checkout_verify',
          p_actor: user.id,
        });
        return json(200, { ok: true, reconciledToPaid: false, paymentRequest: mapRequest(updated) });
      }

      case 'status': {
        const row = await loadRequestAsParty(admin, String(body.paymentRequestId ?? ''), user.id);
        if (!razorpayConfig()) {
          return json(200, { ok: true, reconciled: false, paymentStatus: row.status, paymentRequest: mapRequest(row), message: 'Razorpay is not configured; showing stored status.' });
        }
        const rec = await reconcile(admin, row, 'status_reconcile');
        return json(200, {
          ok: true,
          reconciled: rec.paid && row.status !== 'PAID',
          paymentStatus: rec.row.status,
          paymentRequest: mapRequest(rec.row),
          message: rec.paid ? 'Payment verified with Razorpay.' : 'No captured payment found yet.',
        });
      }

      case 'pay_now': {
        const poId = String(body.orderId ?? body.purchaseOrderId ?? '');
        const quotationId = String(body.quotationId ?? '');
        if (!poId && !quotationId) throw new HttpError(400, 'orderId or quotationId is required.');
        // RLS (user client) proves the caller can see the PO; then require the caller to be its buyer.
        let q = userClient.from('new_purchase_orders').select('*');
        q = poId ? q.eq('id', poId) : q.eq('quotation_id', quotationId);
        const { data: pos } = await q.order('created_at', { ascending: false }).limit(1);
        const po = (pos ?? [])[0];
        if (!po) throw new HttpError(404, 'Purchase order not found. Accept the quotation first.');
        if (po.manufacturer_user_id !== user.id) throw new HttpError(403, 'Only the buying manufacturer can pay this purchase order.');
        if (po.payment_status === 'PAID') throw new HttpError(409, 'This purchase order is already paid.', { code: 'ALREADY_PAID' });
        if (po.status !== 'AWAITING_PAYMENT' || po.payment_status !== 'UNPAID') {
          throw new HttpError(409, `This purchase order is not awaiting payment (status ${po.status}).`, { code: 'NOT_PAYABLE' });
        }
        const { keyId } = requireB2bRazorpay();

        let active = await findActiveRequest(admin, po.id);
        if (active?.status === 'PAID') throw new HttpError(409, 'This purchase order is already paid.', { code: 'ALREADY_PAID' });
        if (active?.status === 'AUTHORIZED') throw new HttpError(409, 'A payment is already being confirmed for this order.', { code: 'PAYMENT_IN_PROGRESS' });
        if (active && ACTIVE_UNPAID.includes(active.status)) {
          // A payment may already have been captured on this order (e.g. app closed after paying): never charge twice.
          const rec = await reconcile(admin, active, 'status_reconcile');
          if (rec.paid) return json(409, { ok: false, error: 'This purchase order is already paid.', code: 'ALREADY_PAID', paymentRequest: mapRequest(rec.row) });
          const expired = active.expires_at && new Date(active.expires_at).getTime() < Date.now();
          if (!expired) {
            return json(200, { ok: true, reused: true, paymentRequest: mapRequest(active), checkout: checkoutPayload(active, keyId) });
          }
          await callRpc(admin, 'new_b2b_payment_mark_failed', {
            p_payment_request_id: active.id, p_reason: 'Payment link expired', p_cancelled_only: false, p_source: 'system', p_actor: null,
          });
          active = null;
        }

        const amountPaise = Math.round(Number(po.total_amount) * 100);
        if (!Number.isInteger(amountPaise) || amountPaise < 100) throw new HttpError(400, 'Invalid purchase order amount.');
        const order = await razorpayFetch<{ id: string; amount: number }>('/orders', {
          method: 'POST',
          body: {
            amount: amountPaise,
            currency: 'INR',
            receipt: String(po.po_number).slice(0, 40),
            payment_capture: 1,
            notes: { scope: 'b2b', purchase_order_id: po.id, po_number: String(po.po_number), initiated_by: 'manufacturer' },
          },
        });
        if (!order?.id || Number(order.amount) !== amountPaise) throw new HttpError(502, 'Razorpay returned an unexpected order.');
        let row: any;
        try {
          row = await callRpc(admin, 'new_b2b_payment_open_by_manufacturer', {
            p_purchase_order_id: po.id,
            p_manufacturer_user_id: user.id,
            p_razorpay_order_id: order.id,
            p_mode: razorpayMode() === 'live' ? 'live' : 'test',
          });
        } catch (err) {
          // Concurrent tap: another request won the one-active-request-per-PO index. Reuse it (the unused
          // Razorpay order simply expires unpaid).
          const winner = await findActiveRequest(admin, po.id);
          if (winner && ACTIVE_UNPAID.includes(winner.status)) {
            return json(200, { ok: true, reused: true, paymentRequest: mapRequest(winner), checkout: checkoutPayload(winner, keyId) });
          }
          throw err;
        }
        return json(200, { ok: true, reused: false, paymentRequest: mapRequest(row), checkout: checkoutPayload(row, keyId) });
      }

      default:
        throw new HttpError(400, 'Unknown action.');
    }
  } catch (err) {
    return handleError(err);
  }
});

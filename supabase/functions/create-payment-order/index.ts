// PicklePro · create-payment-order (Razorpay Test Mode)
// Name kept as the existing frontend calls it (services/newPaymentApiClient.ts) — documented exception to the
// new-prefix convention. Flow: authenticate -> require Razorpay secrets -> place the order transactionally in
// PostgreSQL (server prices, stock reservation, slot booking; fulfilments hidden from manufacturers until paid)
// -> create the Razorpay order for the DB-computed amount in paise -> attach it. Never returns the key secret.
import { HttpError, callRpc, getAdminClient, handleError, json, preflight, readBody, requireUser } from '../_shared/newEdgeCommon.ts';
import { razorpayFetch, requireRazorpay } from '../_shared/newRazorpay.ts';

function addressFrom(body: Record<string, any>): { addressId: string | null; address: string } {
  const a = body.address;
  if (body.addressId) return { addressId: String(body.addressId), address: '' };
  if (a && typeof a === 'object') {
    if (a.id) return { addressId: String(a.id), address: '' };
    return { addressId: null, address: [a.line1, a.line2].filter(Boolean).join(', ') };
  }
  return { addressId: null, address: String(a ?? '') };
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    const { user, userClient } = await requireUser(req);
    const { keyId } = requireRazorpay(); // 503 before any order/stock is touched when secrets are missing
    const admin = getAdminClient();
    const body = await readBody(req);
    const items: any[] = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
    const { addressId, address } = addressFrom(body);

    const placed = await callRpc(userClient, 'new_place_order', {
      p_payload: {
        items: items.map((i) => ({ productId: i.productId, sizeLabel: i.sizeLabel, quantity: i.quantity })),
        addressId,
        address,
        paymentMethod: 'Razorpay',
        promoCode: body.promoCode ?? null,
        deliverySlot: body.deliverySlot ?? body.slotId ?? null,
        idempotencyKey: body.idempotencyKey ?? null,
      },
    });

    const { data: order } = await admin.from('customer_orders')
      .select('id,user_id,total,awaiting_payment,payment_status,status,razorpay_order_id,order_number')
      .eq('id', placed.orderId).single();
    if (!order || order.user_id !== user.id) throw new HttpError(404, 'Order not found.');
    if (order.payment_status === 'PAID') {
      throw new HttpError(409, 'This checkout has already been paid.', { code: 'ALREADY_PAID', orderId: order.id });
    }
    if (!order.awaiting_payment) {
      throw new HttpError(409, 'This checkout attempt has expired. Please start the payment again.', { code: 'CHECKOUT_EXPIRED', orderId: order.id });
    }
    const amountPaise = Number(order.total) * 100;

    let razorpayOrderId = order.razorpay_order_id as string | null;
    if (!razorpayOrderId) {
      try {
        const rzp = await razorpayFetch<{ id: string; amount: number; currency: string }>('/orders', {
          method: 'POST',
          body: { amount: amountPaise, currency: 'INR', receipt: String(order.id).slice(0, 40), notes: { order_id: order.id, user_id: user.id } },
        });
        if (Number(rzp.amount) !== amountPaise) throw new HttpError(502, 'Payment provider returned an unexpected amount.');
        const attached = await callRpc(admin, 'new_attach_razorpay_order', {
          p_order_id: order.id, p_razorpay_order_id: rzp.id, p_amount_paise: amountPaise,
        });
        razorpayOrderId = String(attached.razorpayOrderId);
      } catch (err) {
        // Provider order could not be created: release the reserved stock + slot right away (no partial order left).
        await admin.from('customer_orders').update({ payment_expires_at: new Date(Date.now() - 1000).toISOString() })
          .eq('id', order.id).is('razorpay_order_id', null).eq('awaiting_payment', true);
        await admin.rpc('new_expire_unpaid_orders');
        throw err;
      }
    }

    return json(200, {
      ok: true,
      orderId: order.id,
      orderNumber: order.order_number,
      razorpayOrderId,
      amount: amountPaise,
      currency: 'INR',
      keyId,
      duplicate: Boolean(placed.duplicate),
    });
  } catch (err) {
    return handleError(err);
  }
});

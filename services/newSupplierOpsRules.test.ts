import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SHIPMENT_STAGES,
  isOwnGodownPhotoPath,
  canCancelShipment,
  classifySupplierOrder,
  computeInvoiceTotals,
  nextShipmentStage,
  plannedShipmentQuantity,
  ratePct,
  remainingToShip,
  summariseReceivables,
  validateNewShipmentQuantity,
  validateReceiptInput,
  validateStageDetails,
  validateTransferInput,
} from './newSupplierOpsRules';

describe('shipment stages', () => {
  it('has PREPARING plus the seven delivery stages in order', () => {
    assert.deepEqual([...SHIPMENT_STAGES], ['PREPARING', 'ORDER_PREPARED', 'PACKAGING_COMPLETED', 'READY_FOR_DISPATCH', 'DISPATCHED', 'IN_TRANSIT', 'REACHED_DESTINATION', 'DELIVERED']);
  });
  it('only allows the next stage', () => {
    assert.equal(nextShipmentStage('PREPARING'), 'ORDER_PREPARED');
    assert.equal(nextShipmentStage('IN_TRANSIT'), 'REACHED_DESTINATION');
    assert.equal(nextShipmentStage('DELIVERED'), null);
    assert.equal(nextShipmentStage('CANCELLED'), null);
  });
  it('cancel only before dispatch', () => {
    assert.equal(canCancelShipment('READY_FOR_DISPATCH'), true);
    assert.equal(canCancelShipment('DISPATCHED'), false);
    assert.equal(canCancelShipment('DELIVERED'), false);
  });
  it('dispatch needs transporter and tracking or vehicle', () => {
    assert.match(validateStageDetails('DISPATCHED', {}) ?? '', /transporter/i);
    assert.match(validateStageDetails('DISPATCHED', { transporterName: 'ABC' }) ?? '', /tracking reference or a vehicle/i);
    assert.equal(validateStageDetails('DISPATCHED', { transporterName: 'ABC', vehicleNumber: 'AP-1' }), null);
    assert.equal(validateStageDetails('DISPATCHED', { transporterName: 'ABC', trackingReference: 'LR1' }), null);
  });
  it('delivery needs proof', () => {
    assert.match(validateStageDetails('DELIVERED', {}) ?? '', /proof of delivery/i);
    assert.equal(validateStageDetails('DELIVERED', { proofPath: 'x/y.jpg' }), null);
    assert.equal(validateStageDetails('DELIVERED', { existingProofOfDelivery: 'x/y.jpg' }), null);
  });
  it('prepared quantity cannot exceed shipment quantity', () => {
    assert.match(validateStageDetails('ORDER_PREPARED', { preparedQuantity: '11', shipmentQuantity: 10 }) ?? '', /cannot exceed/);
    assert.equal(validateStageDetails('ORDER_PREPARED', { preparedQuantity: '10', shipmentQuantity: 10 }), null);
  });
});

describe('supplier order buckets', () => {
  it('maps lifecycle to NEW / CONFIRMED / PREPARING / COMPLETED', () => {
    assert.equal(classifySupplierOrder({ status: 'AWAITING_PAYMENT' }), 'NEW');
    assert.equal(classifySupplierOrder({ status: 'CONFIRMED' }), 'NEW');
    assert.equal(classifySupplierOrder({ status: 'CONFIRMED', supplierConfirmedAt: '2026-01-01' }), 'CONFIRMED');
    assert.equal(classifySupplierOrder({ status: 'CONFIRMED', supplierConfirmedAt: 'x' }, [{ stage: 'PREPARING', quantity: 5 }]), 'PREPARING');
    assert.equal(classifySupplierOrder({ status: 'DISPATCHED', supplierConfirmedAt: 'x' }), 'PREPARING');
    assert.equal(classifySupplierOrder({ status: 'PARTIALLY_RECEIVED', supplierConfirmedAt: 'x' }), 'PREPARING');
    assert.equal(classifySupplierOrder({ status: 'RECEIVED', supplierConfirmedAt: 'x' }), 'COMPLETED');
    assert.equal(classifySupplierOrder({ status: 'CLOSED' }), 'COMPLETED');
    assert.equal(classifySupplierOrder({ status: 'CANCELLED' }), 'CANCELLED');
  });
  it('cancelled shipments do not count as preparing', () => {
    assert.equal(classifySupplierOrder({ status: 'CONFIRMED', supplierConfirmedAt: 'x' }, [{ stage: 'CANCELLED', quantity: 5 }]), 'CONFIRMED');
  });
  it('remaining quantity ignores cancelled shipments', () => {
    const s = [{ stage: 'DISPATCHED', quantity: 60 }, { stage: 'CANCELLED', quantity: 30 }];
    assert.equal(plannedShipmentQuantity(s), 60);
    assert.equal(remainingToShip(100, s), 40);
    assert.equal(remainingToShip(50, s), 0);
  });
  it('validates new shipment quantity', () => {
    assert.ok(validateNewShipmentQuantity('', 10));
    assert.ok(validateNewShipmentQuantity('0', 10));
    assert.ok(validateNewShipmentQuantity('11', 10));
    assert.equal(validateNewShipmentQuantity('10', 10), null);
  });
});

describe('invoices and receivables', () => {
  it('computes totals from an explicit tax rate only', () => {
    assert.deepEqual(computeInvoiceTotals(5000, 5), { subtotal: 5000, tax: 250, total: 5250 });
    assert.deepEqual(computeInvoiceTotals(5000, 0), { subtotal: 5000, tax: 0, total: 5000 });
    assert.equal(computeInvoiceTotals(5000, NaN), null);
    assert.equal(computeInvoiceTotals(5000, 101), null);
    assert.equal(computeInvoiceTotals(0, 5), null);
  });
  it('receipt validation', () => {
    assert.ok(validateReceiptInput('', 100));
    assert.ok(validateReceiptInput('-1', 100));
    assert.ok(validateReceiptInput('101', 100));
    assert.equal(validateReceiptInput('100', 100), null);
  });
  it('summarises only real rows; empty gives zeros', () => {
    assert.deepEqual(summariseReceivables([]), { invoiced: 0, received: 0, outstanding: 0, overdueCount: 0, overdueAmount: 0 });
    const r = summariseReceivables([
      { total_amount: '5250', amount_received: '1000', outstanding_amount: '4250', payment_state: 'OVERDUE' },
      { total_amount: '1000', amount_received: '1000', outstanding_amount: '0', payment_state: 'PAID' },
      { total_amount: '900', amount_received: '0', outstanding_amount: '900', payment_state: 'CANCELLED' },
    ]);
    assert.equal(r.invoiced, 6250); assert.equal(r.received, 2000); assert.equal(r.outstanding, 4250);
    assert.equal(r.overdueCount, 1); assert.equal(r.overdueAmount, 4250);
  });
});

describe('stock transfer and rates', () => {
  it('validates transfers', () => {
    assert.ok(validateTransferInput('5', 10, true));
    assert.ok(validateTransferInput('', 10, false));
    assert.ok(validateTransferInput('11', 10, false));
    assert.equal(validateTransferInput('10', 10, false), null);
  });
  it('rates are null without data', () => {
    assert.equal(ratePct(1, 0), null);
    assert.equal(ratePct(1, 3), 33.3);
    assert.equal(ratePct(3, 3), 100);
  });
});

describe('isOwnGodownPhotoPath', () => {
  const uid = '11111111-0000-4000-8000-000000000003';
  it('accepts photos in the supplier\'s own product-photos folder', () => {
    assert.equal(isOwnGodownPhotoPath(uid, `${uid}/product-photos/1700000000-godown.jpg`), true);
  });
  it('rejects other suppliers, other folders, traversal and non-strings', () => {
    assert.equal(isOwnGodownPhotoPath(uid, '11111111-0000-4000-8000-000000000006/product-photos/x.jpg'), false);
    assert.equal(isOwnGodownPhotoPath(uid, `${uid}/quality-certificates/x.pdf`), false);
    assert.equal(isOwnGodownPhotoPath(uid, `${uid}/product-photos/../../x.jpg`), false);
    assert.equal(isOwnGodownPhotoPath(uid, null), false);
    assert.equal(isOwnGodownPhotoPath('not-a-uuid', 'not-a-uuid/product-photos/x.jpg'), false);
  });
});

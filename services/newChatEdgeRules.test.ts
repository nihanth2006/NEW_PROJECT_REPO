import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CHAT_ACTIONS,
  clampPageSize,
  conversationRequestId,
  cursorOrFilter,
  isAttachmentPathInConversation,
  isSafeId,
  mapConversationRow,
  mapMessageRow,
  mapQuotationRow,
  normalizeQuotationStatus as edgeNormalize,
  optionalAmount,
  optionalDate,
  parseChatAction,
  parseCursor,
  resolveParticipants,
} from '../supabase/functions/new-business-chat/newChatEdgeRules';
import { normalizeQuotationStatus as appNormalize } from './newBusinessChatRules';

const MFG = '11111111-0000-4000-8000-000000000002';
const SUP = '11111111-0000-4000-8000-000000000003';
const OTHER = '11111111-0000-4000-8000-000000000006';
const CONV = 'conv-0123456789abcdef0123456789abcdef';

describe('new-business-chat rules copy', () => {
  it('is byte-identical to the app rules, so client and server validate the same way', () => {
    const root = join(__dirname, '..');
    const app = readFileSync(join(root, 'services/newBusinessChatRules.ts'), 'utf8');
    const edge = readFileSync(join(root, 'supabase/functions/new-business-chat/newBusinessChatRules.ts'), 'utf8');
    assert.equal(edge, app);
  });

  it('normalises quotation statuses exactly like the app', () => {
    for (const s of ['draft', 'Sent', 'VIEWED', 'quoted', 'negotiating', 'accepted', 'Rejected', 'expired', '', null, 'junk']) {
      assert.equal(edgeNormalize(s), appNormalize(s), String(s));
    }
  });
});

describe('actions and ids', () => {
  it('accepts exactly the actions the client sends', () => {
    for (const a of CHAT_ACTIONS) assert.equal(parseChatAction(a), a);
    assert.equal(parseChatAction('delete_everything'), null);
    assert.equal(parseChatAction(undefined), null);
    assert.equal(parseChatAction(' list_messages '), 'list_messages');
  });

  it('only accepts safe server-style ids (no filter or path injection)', () => {
    assert.equal(isSafeId(CONV), true);
    assert.equal(isSafeId('quo-abc_123'), true);
    for (const bad of ['', 'a', 'conv-1,id.neq.x', 'conv/../x', 'conv 1', 'x'.repeat(81), 42, null]) {
      assert.equal(isSafeId(bad), false, String(bad));
    }
  });
});

describe('pagination', () => {
  it('clamps page size to 1..50 with a default of 30', () => {
    assert.equal(clampPageSize(undefined), 30);
    assert.equal(clampPageSize(0), 30);
    assert.equal(clampPageSize(10), 10);
    assert.equal(clampPageSize(1000), 50);
  });

  it('validates cursors and builds a keyset filter', () => {
    assert.equal(parseCursor(undefined, undefined), null);
    assert.equal(parseCursor('not a date', 'msg-1'), 'invalid');
    assert.equal(parseCursor('2026-12-20T08:00:00Z', 'msg-1),or(id.gt.0'), 'invalid');
    const c = parseCursor('2026-12-20T08:00:00Z', 'msg-abc');
    assert.ok(c && c !== 'invalid');
    assert.equal(cursorOrFilter(c), 'created_at.lt.2026-12-20T08:00:00.000Z,and(created_at.eq.2026-12-20T08:00:00.000Z,id.lt.msg-abc)');
  });
});

describe('attachments', () => {
  it('keeps attachment paths inside the conversation folder', () => {
    assert.equal(isAttachmentPathInConversation(`${CONV}/images/1-a.jpg`, CONV), true);
    assert.equal(isAttachmentPathInConversation(`${CONV}/documents/1-a.pdf`, CONV), true);
    assert.equal(isAttachmentPathInConversation(`conv-other/images/1-a.jpg`, CONV), false);
    assert.equal(isAttachmentPathInConversation(`${CONV}/secrets/1-a.jpg`, CONV), false);
    assert.equal(isAttachmentPathInConversation(`${CONV}/images/../../x.jpg`, CONV), false);
    assert.equal(isAttachmentPathInConversation(`${CONV}/images/a/b.jpg`, CONV), false);
    assert.equal(isAttachmentPathInConversation(null, CONV), false);
  });
});

describe('participants', () => {
  it('fills the missing party with the caller', () => {
    assert.deepEqual(resolveParticipants(MFG, { supplierUserId: SUP }), { manufacturerUserId: MFG, supplierUserId: SUP });
    assert.deepEqual(resolveParticipants(SUP, { manufacturerUserId: MFG }), { manufacturerUserId: MFG, supplierUserId: SUP });
  });

  it('refuses conversations the caller is not part of, self-chats and bad ids', () => {
    assert.equal(resolveParticipants(OTHER, { manufacturerUserId: MFG, supplierUserId: SUP }), null);
    assert.equal(resolveParticipants(MFG, { manufacturerUserId: MFG, supplierUserId: MFG }), null);
    assert.equal(resolveParticipants(MFG, { supplierUserId: 'supplier-demo-user' }), null);
    assert.equal(resolveParticipants(MFG, {}), null);
  });

  it('derives a safe context key', () => {
    assert.equal(conversationRequestId({ isDirectChat: true, requestId: 'X' }), 'DIRECT');
    assert.equal(conversationRequestId({ requestId: 'OR-6637e96d' }), 'OR-6637e96d');
    assert.equal(conversationRequestId({ requirementId: 'abc' }), 'abc');
    assert.equal(conversationRequestId({ requestId: "x'); drop table y; --" }), 'DIRECT');
    assert.equal(conversationRequestId({}), 'DIRECT');
  });
});

describe('input coercion', () => {
  it('never turns missing numbers or dates into zero or today', () => {
    assert.equal(optionalAmount(undefined), null);
    assert.equal(optionalAmount(''), null);
    assert.equal(optionalAmount('12.5'), 12.5);
    assert.equal(optionalAmount(-1), 'invalid');
    assert.equal(optionalAmount('abc'), 'invalid');
    assert.equal(optionalDate(undefined), null);
    assert.equal(optionalDate('2026-12-31'), '2026-12-31');
    assert.equal(optionalDate('tomorrow'), 'invalid');
  });
});

describe('row mappers', () => {
  it('map rows to the camelCase shapes the screens use', () => {
    const conv = mapConversationRow({ id: CONV, manufacturer_user_id: MFG, supplier_user_id: SUP, request_id: 'DIRECT', conversation_status: 'archived', required_quantity: '12' });
    assert.equal(conv.isDirectChat, true);
    assert.equal(conv.conversationStatus, 'archived');
    assert.equal(conv.requiredQuantity, 12);

    const msg = mapMessageRow({ id: 'msg-1', conversation_id: CONV, sender_id: SUP, sender_role: 'supplier', message_type: 'bogus', content: 'hi', created_at: '2026-12-20T08:00:00Z', metadata: { cardType: 'payment_request' } });
    assert.equal(msg.messageType, 'payment_request');
    assert.equal(msg.createdAtIso, '2026-12-20T08:00:00Z');
    assert.equal(msg.quotation, null);

    const q = mapQuotationRow({ id: 'quo-1', conversation_id: CONV, manufacturer_user_id: MFG, supplier_user_id: SUP, status: 'quoted', quoted_price_per_unit: null, expected_price: '100' });
    assert.equal(q.status, 'Quoted');
    assert.equal(q.quotedPricePerUnit, null); // missing price stays missing, never 0
    assert.equal(q.expectedPrice, 100);
  });
});

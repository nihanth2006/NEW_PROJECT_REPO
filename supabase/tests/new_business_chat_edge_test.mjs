// Live tests for the new-business-chat Edge Function.
// Creates ONE labelled test conversation (request_id "E2E-CHAT-<timestamp>") between the approved test manufacturer
// and the approved test supplier, and prints its id. Messages are immutable for users, so remove the test rows
// afterwards with supabase/tests/new_business_chat_edge_cleanup.sql.
// Quotations are rejected, never accepted, so no purchase order is created.
//
// Run: TEST_PASSWORD=... SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... node supabase/tests/new_business_chat_edge_test.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createClient } = require('@supabase/supabase-js');

const U = process.env.SUPABASE_URL;
const K = process.env.SUPABASE_PUBLISHABLE_KEY;
const P = process.env.TEST_PASSWORD;
if (!U || !K || !P) { console.error('Missing SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY or TEST_PASSWORD.'); process.exit(2); }
const FN = `${U}/functions/v1/new-business-chat`;
const ID = (n) => `11111111-0000-4000-8000-00000000000${n}`;
const MFG = ID(2), SUPA = ID(3);

async function token(email) {
  const c = createClient(U, K, { auth: { persistSession: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password: P });
  if (error) throw new Error(`${email}: ${error.message}`);
  return data.session.access_token;
}
async function call(tok, body) {
  const r = await fetch(FN, { method: 'POST', headers: { apikey: K, 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
async function upload(tok, params, bytes, type) {
  const qs = new URLSearchParams({ action: 'upload_attachment', ...params }).toString();
  const r = await fetch(`${FN}?${qs}`, { method: 'POST', headers: { apikey: K, Authorization: `Bearer ${tok}`, 'Content-Type': type }, body: bytes });
  let j = {}; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name} — ${JSON.stringify(detail).slice(0, 300)}`); }
}

const [mfg, supA, supB, cust] = await Promise.all([
  token('p1test.manufacturer@picklepro.test'), token('p1test.supplier@picklepro.test'),
  token('p1test.supplier2@picklepro.test'), token('p1test.customer@picklepro.test'),
]);
const label = `E2E-CHAT-${Date.now()}`;

// --- access and input checks
let r = await call(null, { action: 'list_conversations', role: 'supplier' });
check('no session is refused (401)', r.status === 401, r);
r = await call(supA, { action: 'drop_tables' });
check('unknown action is rejected (400)', r.status === 400, r);
r = await call(supA, { action: 'list_conversations', role: 'admin' });
check('invalid role is rejected (400)', r.status === 400, r);

// --- directory
r = await call(mfg, { action: 'suppliers_directory', search: '' });
check('manufacturer sees approved suppliers in the directory', r.status === 200 && r.body.suppliers?.some((s) => s.supplierUserId === SUPA), r);
check('directory excludes the draft supplier', !r.body.suppliers?.some((s) => s.supplierUserId === ID(6)), r.body.suppliers);
r = await call(supA, { action: 'suppliers_directory' });
check('supplier gets no directory listing', r.status === 200 && r.body.suppliers?.length === 0, r);

// --- open conversation
r = await call(mfg, { action: 'open_conversation', supplierUserId: SUPA, requestId: label, ingredientName: 'E2E Chat Test Chilli', requiredQuantity: 10, unit: 'kg' });
const conv = r.body.conversation;
check('manufacturer opens a conversation with an approved supplier', r.status === 200 && conv?.id?.startsWith('conv-') && conv.requestId === label, r);
console.log(`TEST_CONVERSATION_ID ${conv?.id}`);
check('participant names come from verified profiles, not the request', conv && conv.manufacturerName !== 'Manufacturer Partner' && conv.supplierName !== 'Verified Supplier', conv);
r = await call(supA, { action: 'open_conversation', manufacturerUserId: MFG, requestId: label });
check('reopening from the other side returns the same conversation', r.body.conversation?.id === conv?.id, r);
r = await call(cust, { action: 'open_conversation', manufacturerUserId: MFG, supplierUserId: SUPA, requestId: label });
check('customer cannot open a conversation between other parties (403)', r.status === 403, r);
r = await call(supB, { action: 'open_conversation', manufacturerUserId: MFG, requestId: `${label}-B` });
check('draft supplier cannot open a conversation', r.status === 403, r);
r = await call(mfg, { action: 'open_conversation', supplierUserId: 'supplier-demo-user' });
check('demo / invalid participant ids are refused (403)', r.status === 403, r);

// --- messages
r = await call(mfg, { action: 'send_message', conversationId: conv.id, text: 'E2E chat test: first message', clientTempId: 'tmp-1' });
const m1 = r.body.message;
check('manufacturer sends a text message', r.status === 200 && m1?.senderId === MFG && m1?.senderRole === 'manufacturer' && m1?.clientTempId === 'tmp-1', r);
r = await call(supA, { action: 'send_message', conversationId: conv.id, text: 'E2E chat test: reply' });
const m2 = r.body.message;
check('supplier replies', r.status === 200 && m2?.senderRole === 'supplier', r);
r = await call(supA, { action: 'send_message', conversationId: conv.id, text: 'x', messageType: 'payment_request' });
check('server-only message types are refused (400)', r.status === 400, r);
r = await call(supA, { action: 'send_message', conversationId: conv.id, text: '   ' });
check('empty message is refused (400)', r.status === 400, r);
r = await call(cust, { action: 'send_message', conversationId: conv.id, text: 'intrusion' });
check('customer cannot post into the conversation (404)', r.status === 404, r);
r = await call(supB, { action: 'list_messages', conversationId: conv.id });
check('another supplier cannot read the conversation (404)', r.status === 404, r);
r = await call(supA, { action: 'list_messages', conversationId: "conv-1,id.neq.x" });
check('filter-injection conversation id is rejected (400)', r.status === 400, r);

r = await call(supA, { action: 'list_messages', conversationId: conv.id, limit: 1 });
const page1 = r.body;
check('first page returns the newest message and a cursor', r.status === 200 && page1.messages?.length === 1 && page1.messages[0].id === m2?.id && page1.pagination?.hasMore === true, r);
r = await call(supA, { action: 'list_messages', conversationId: conv.id, limit: 1, ...page1.pagination?.nextCursor });
check('second page returns the older message without overlap', r.status === 200 && r.body.messages?.[0]?.id === m1?.id, r);
r = await call(supA, { action: 'list_messages', conversationId: conv.id, beforeCreatedAt: 'yesterday', beforeId: 'x' });
check('malformed cursor is rejected (400)', r.status === 400, r);

// --- attachments
const pdf = new TextEncoder().encode('%PDF-1.4\n% E2E chat test document\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
r = await upload(supA, { conversationId: conv.id, fileName: 'e2e-spec.pdf', mimeType: 'application/pdf', kind: 'pdf', caption: 'E2E spec sheet' }, pdf, 'application/pdf');
const att = r.body.attachment;
check('supplier uploads a PDF into the conversation folder', r.status === 200 && att?.path?.startsWith(`${conv.id}/documents/`) && r.body.message?.messageType === 'pdf', r);
if (att?.signedUrl) {
  const f = await fetch(att.signedUrl);
  check('upload returns a working signed link', f.status === 200, f.status);
}
const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
r = await upload(supA, { conversationId: conv.id, fileName: 'evil.pdf', mimeType: 'application/pdf', kind: 'pdf' }, html, 'application/pdf');
check('spoofed file (HTML renamed .pdf) is rejected (400)', r.status === 400, r);
r = await upload(cust, { conversationId: conv.id, fileName: 'x.pdf', mimeType: 'application/pdf', kind: 'pdf' }, pdf, 'application/pdf');
check('non-participant cannot upload (404)', r.status === 404, r);
r = await call(mfg, { action: 'signed_url', conversationId: conv.id, attachmentPath: att?.path, downloadName: 'spec.pdf' });
check('other participant gets a signed link', r.status === 200 && typeof r.body.signedUrl === 'string', r);
r = await call(mfg, { action: 'signed_url', conversationId: conv.id, attachmentPath: `conv-someoneelse/documents/x.pdf` });
check('signed link for a path outside the conversation is refused (400)', r.status === 400, r);
r = await call(supB, { action: 'signed_url', conversationId: conv.id, attachmentPath: att?.path });
check('non-participant cannot get a signed link (404)', r.status === 404, r);

// --- quotations (rejected at the end; never accepted, so no purchase order)
r = await call(mfg, { action: 'create_quotation', conversationId: conv.id, materialName: 'E2E Chat Test Chilli', requiredQuantity: 10, unit: 'kg', requiredGrade: 'Grade A', expectedPrice: 120 });
const q = r.body.quotation;
check('manufacturer requests a quotation (Sent + card message)', r.status === 200 && q?.status === 'Sent' && r.body.message?.messageType === 'quotation_request', r);
r = await call(mfg, { action: 'respond_quotation', quotationId: q?.id, quotedPricePerUnit: 1, availableQuantity: 1 });
check('manufacturer cannot quote a price (403)', r.status === 403, r);
r = await call(supA, { action: 'respond_quotation', quotationId: q?.id, quotedPricePerUnit: 0, availableQuantity: 10 });
check('zero price is refused (400)', r.status === 400, r);
r = await call(supA, { action: 'respond_quotation', quotationId: q?.id, quotedPricePerUnit: 110, availableQuantity: 10, deliveryCommitment: 'E2E 3 days' });
check('supplier quotes (Quoted + card message)', r.status === 200 && r.body.quotation?.status === 'Quoted' && r.body.quotation?.quotedPricePerUnit === 110, r);
r = await call(supA, { action: 'update_quotation_status', quotationId: q?.id, status: 'Accepted' });
check('supplier cannot accept their own quotation (403)', r.status === 403, r);
r = await call(cust, { action: 'update_quotation_status', quotationId: q?.id, status: 'Rejected' });
check('non-participant cannot change a quotation (404)', r.status === 404, r);
r = await call(mfg, { action: 'update_quotation_status', quotationId: q?.id, status: 'Rejected' });
check('manufacturer rejects the quotation (no purchase order)', r.status === 200 && r.body.quotation?.status === 'Rejected' && !r.body.createdPurchaseOrderId, r);
r = await call(mfg, { action: 'update_quotation_status', quotationId: q?.id, status: 'Accepted' });
check('final quotation cannot be changed (409)', r.status === 409, r);
r = await call(supA, { action: 'list_quotations', conversationId: conv.id });
check('list_quotations returns the quotation', r.status === 200 && r.body.quotations?.some((x) => x.id === q?.id), r);

// --- archive, inbox, name resolution
r = await call(supA, { action: 'archive_conversation', conversationId: conv.id, archived: true });
check('supplier archives the conversation', r.status === 200 && r.body.conversationStatus === 'archived', r);
r = await call(supA, { action: 'list_conversations', role: 'supplier', status: 'archived' });
check('archived inbox lists it', r.body.conversations?.some((c) => c.id === conv.id), r);
r = await call(supA, { action: 'archive_conversation', conversationId: conv.id, archived: false });
check('supplier restores it', r.body.conversationStatus === 'active', r);
r = await call(cust, { action: 'archive_conversation', conversationId: conv.id, archived: true });
check('non-participant cannot archive (404)', r.status === 404, r);
r = await call(mfg, { action: 'list_conversations', role: 'manufacturer' });
check('manufacturer inbox lists it', r.body.conversations?.some((c) => c.id === conv.id), r);
r = await call(supA, { action: 'resolve_manufacturers', manufacturerIds: [MFG, ID(7), 'not-a-uuid'] });
check('supplier resolves only related manufacturers', r.status === 200 && r.body.manufacturers?.[MFG]?.companyName && !r.body.manufacturers?.[ID(7)], r);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

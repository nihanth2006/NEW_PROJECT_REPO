// PicklePro · new-business-chat (Supabase Edge Function, Deno)
// Private manufacturer <-> supplier Business Chat: conversations, messages, attachments, quotations.
//
// Security model: every read and write runs with the CALLER's JWT (getUserClient), so row-level security and the
// database guards decide access exactly as they do for the app's direct-table path:
//   new_conversation_guard  - participants only, both parties approved, server ids, names from verified profiles
//   new_message_guard       - sender = caller, type/attachment/quotation checks, messages immutable
//   new_quotation_guard     - role-specific fields, protected ids, final statuses locked
//   new_quotation_after     - creates the purchase order when a quotation is Accepted
//   storage new_biz_chat_*  - attachments only inside a conversation the caller belongs to
// The service-role key is never used here. This function adds input validation, file-content checks and
// single-round-trip responses on top of those rules; it cannot grant access the caller does not already have.
import { HttpError, getUserClient, handleError, json, preflight, readBody, requireUser, rpcError } from '../_shared/newEdgeCommon.ts';
import {
  BUSINESS_CHAT_BUCKET,
  MAX_CHAT_PDF_BYTES,
  buildChatAttachmentStoragePath,
  sanitizeStorageFileName,
  validateChatAttachmentUpload,
  validateQuotationTransition,
  type QuotationStatus,
} from './newBusinessChatRules.ts';
import {
  QUOTATION_TARGET_STATUSES,
  clampPageSize,
  cleanText,
  conversationRequestId,
  cursorOrFilter,
  isAttachmentPathInConversation,
  isSafeId,
  isUuid,
  mapConversationRow,
  mapDirectoryRow,
  mapMessageRow,
  mapPaymentRequestRow,
  mapQuotationRow,
  normalizeQuotationStatus,
  optionalAmount,
  optionalDate,
  optionalText,
  parseChatAction,
  parseCursor,
  resolveParticipants,
} from './newChatEdgeRules.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

const SIGNED_URL_TTL_SECONDS = 3600;
const MAX_UPLOAD_BYTES = MAX_CHAT_PDF_BYTES;

function bad(message: string): never {
  throw new HttpError(400, message);
}

function dbError(error: { code?: string; message?: string } | null, fallback: string): HttpError {
  if (!error) return new HttpError(500, fallback);
  // RLS refusal on insert/update surfaces as 42501; our guards raise 42501 / P0001 with a user-facing message.
  return rpcError(error);
}

function dateOnly(v: unknown, field: string): string | null {
  const d = optionalDate(v);
  if (d === 'invalid') bad(`${field} is not a valid date.`);
  return d ? new Date(Date.parse(d)).toISOString().slice(0, 10) : null;
}

function amount(v: unknown, field: string): number | null {
  const n = optionalAmount(v);
  if (n === 'invalid') bad(`${field} must be a non-negative number.`);
  return n;
}

/** Loads a conversation through RLS. Hidden and missing conversations are indistinguishable (404). */
async function loadConversation(db: SupabaseClient, conversationId: unknown) {
  if (!isSafeId(conversationId)) bad('A valid conversationId is required.');
  const { data, error } = await db.from('new_business_conversations').select('*').eq('id', conversationId).maybeSingle();
  if (error) throw dbError(error, 'Unable to load conversation.');
  if (!data) throw new HttpError(404, 'Conversation not found.');
  return data;
}

async function loadQuotation(db: SupabaseClient, quotationId: unknown) {
  if (!isSafeId(quotationId)) bad('A valid quotationId is required.');
  const { data, error } = await db.from('new_business_chat_quotations').select('*').eq('id', quotationId).maybeSingle();
  if (error) throw dbError(error, 'Unable to load quotation.');
  if (!data) throw new HttpError(404, 'Quotation not found.');
  return data;
}

function roleIn(userId: string, row: { manufacturer_user_id: string; supplier_user_id: string }): 'manufacturer' | 'supplier' {
  if (userId === row.manufacturer_user_id) return 'manufacturer';
  if (userId === row.supplier_user_id) return 'supplier';
  throw new HttpError(403, 'Forbidden: you are not a participant in this conversation.');
}

async function insertMessage(db: SupabaseClient, row: Record<string, unknown>) {
  const { data, error } = await db.from('new_business_messages').insert({ id: 'x', ...row }).select('*').single();
  if (error || !data) throw dbError(error, 'Message delivery failed.');
  return data;
}

// ------------------------------------------------------------------------------------------------ actions

async function suppliersDirectory(db: SupabaseClient, body: Record<string, any>) {
  const { data, error } = await db.rpc('new_supplier_directory', { p_search: cleanText(body.search, 80) });
  if (error) throw dbError(error, 'Unable to load suppliers.');
  return { ok: true, suppliers: (data ?? []).map(mapDirectoryRow) };
}

/** Business names of manufacturers the caller already has a relationship with (open requests or conversations
 *  visible under RLS, or the caller's own profile). Nothing else is resolved. */
async function resolveManufacturers(db: SupabaseClient, userId: string, body: Record<string, any>) {
  const ids = Array.isArray(body.manufacturerIds) ? [...new Set(body.manufacturerIds.filter(isUuid))].slice(0, 100) as string[] : [];
  const out: Record<string, { companyName: string; fullName: string }> = {};
  if (ids.length === 0) return { ok: true, manufacturers: out };
  const [reqs, convs, self] = await Promise.all([
    db.from('new_open_requests').select('manufacturer_user_id, manufacturer_name').in('manufacturer_user_id', ids).limit(500),
    db.from('new_business_conversations').select('manufacturer_user_id, manufacturer_name').in('manufacturer_user_id', ids).limit(500),
    ids.includes(userId) ? db.from('manufacturer_profiles').select('company_name').eq('id', userId).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  for (const r of [...(reqs.data ?? []), ...(convs.data ?? [])] as any[]) {
    const name = cleanText(r.manufacturer_name, 160);
    if (name && !out[r.manufacturer_user_id]) out[r.manufacturer_user_id] = { companyName: name, fullName: '' };
  }
  const selfName = cleanText((self as any).data?.company_name, 160);
  if (selfName) out[userId] = { companyName: selfName, fullName: '' };
  return { ok: true, manufacturers: out };
}

async function listConversations(db: SupabaseClient, userId: string, body: Record<string, any>) {
  const role = body.role === 'supplier' ? 'supplier' : body.role === 'manufacturer' ? 'manufacturer' : null;
  if (!role) bad('role must be "manufacturer" or "supplier".');
  const status = body.status === 'archived' ? 'archived' : 'active';
  const col = role === 'manufacturer' ? 'manufacturer_user_id' : 'supplier_user_id';
  const { data, error } = await db.from('new_business_conversations').select('*')
    .eq(col, userId).eq('conversation_status', status).order('updated_at', { ascending: false }).limit(200);
  if (error) throw dbError(error, 'Unable to load conversations.');
  return { ok: true, conversations: (data ?? []).map(mapConversationRow) };
}

async function openConversation(db: SupabaseClient, userId: string, body: Record<string, any>) {
  const parties = resolveParticipants(userId, body);
  if (!parties) throw new HttpError(403, 'Valid manufacturer and supplier participant IDs are required to open chat.');
  const requestId = conversationRequestId(body);
  const find = () => db.from('new_business_conversations').select('*')
    .eq('manufacturer_user_id', parties.manufacturerUserId).eq('supplier_user_id', parties.supplierUserId)
    .eq('request_id', requestId).maybeSingle();

  const existing = await find();
  if (existing.error) throw dbError(existing.error, 'Unable to open private conversation.');
  if (existing.data) return { ok: true, conversation: mapConversationRow(existing.data) };

  const qty = amount(body.requiredQuantity, 'requiredQuantity') ?? 0;
  const ins = await db.from('new_business_conversations').insert({
    id: 'x', // replaced by new_conversation_guard
    manufacturer_user_id: parties.manufacturerUserId,
    supplier_user_id: parties.supplierUserId,
    request_id: requestId,
    ingredient_name: cleanText(body.ingredientName, 120) || (requestId === 'DIRECT' ? 'Direct Business Inquiry' : 'Raw Ingredient'),
    required_quantity: qty,
    unit: cleanText(body.unit, 20) || 'kg',
    delivery_location: cleanText(body.deliveryLocation, 300),
    ingredient_listing_id: optionalText(body.ingredientListingId, 100),
    requirement_id: optionalText(body.requirementId, 100),
    desired_purchase_date: dateOnly(body.desiredPurchaseDate, 'desiredPurchaseDate'),
    desired_delivery_date: dateOnly(body.desiredDeliveryDate, 'desiredDeliveryDate'),
    godown_name: optionalText(body.godownName, 120),
    supplier_city: optionalText(body.supplierCity, 80),
    supplier_state: optionalText(body.supplierState, 80),
  }).select('*').single();

  if (ins.error?.code === '23505') {
    // Opened concurrently by the other party: return the conversation that now exists.
    const again = await find();
    if (again.data) return { ok: true, conversation: mapConversationRow(again.data) };
  }
  if (ins.error || !ins.data) throw dbError(ins.error, 'Unable to open private conversation.');
  return { ok: true, conversation: mapConversationRow(ins.data) };
}

async function archiveConversation(db: SupabaseClient, body: Record<string, any>) {
  if (!isSafeId(body.conversationId)) bad('A valid conversationId is required.');
  if (typeof body.archived !== 'boolean') bad('archived must be true or false.');
  const next = body.archived ? 'archived' : 'active';
  const { data, error } = await db.from('new_business_conversations').update({ conversation_status: next })
    .eq('id', body.conversationId).select('id, conversation_status').maybeSingle();
  if (error) throw dbError(error, 'Unable to update conversation archive state.');
  if (!data) throw new HttpError(404, 'Conversation not found.');
  return { ok: true, conversationStatus: data.conversation_status === 'archived' ? 'archived' : 'active' };
}

async function listMessages(db: SupabaseClient, body: Record<string, any>) {
  const conv = await loadConversation(db, body.conversationId);
  const limit = clampPageSize(body.limit);
  const cursor = parseCursor(body.beforeCreatedAt, body.beforeId);
  if (cursor === 'invalid') bad('Invalid pagination cursor.');

  let q = db.from('new_business_messages').select('*').eq('conversation_id', conv.id)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit + 1);
  if (cursor) q = q.or(cursorOrFilter(cursor));

  const [msgRes, quoRes, payRes] = await Promise.all([
    q,
    db.from('new_business_chat_quotations').select('*').eq('conversation_id', conv.id).order('created_at', { ascending: false }),
    db.from('new_supplier_payment_requests').select('*').eq('conversation_id', conv.id).order('created_at', { ascending: false }),
  ]);
  if (msgRes.error) throw dbError(msgRes.error, 'Unable to fetch messages.');
  if (quoRes.error) throw dbError(quoRes.error, 'Unable to fetch quotations.');

  const raw = msgRes.data ?? [];
  const hasMore = raw.length > limit;
  const quotations = (quoRes.data ?? []).map(mapQuotationRow);
  const byId = new Map(quotations.map((x) => [x.id, x]));
  const messages = raw.slice(0, limit).reverse().map(mapMessageRow)
    .map((m) => ({ ...m, quotation: m.quotationId ? byId.get(m.quotationId) ?? null : null }));
  return {
    ok: true,
    conversation: mapConversationRow(conv),
    messages,
    quotations,
    // Payment requests are listed read-only for display; payment processing is not part of this function.
    paymentRequests: payRes.error ? [] : (payRes.data ?? []).map(mapPaymentRequestRow),
    pagination: {
      hasMore,
      nextCursor: hasMore && messages.length > 0 ? { beforeCreatedAt: messages[0].createdAtIso, beforeId: messages[0].id } : null,
    },
  };
}

async function sendMessage(db: SupabaseClient, userId: string, body: Record<string, any>) {
  const conv = await loadConversation(db, body.conversationId);
  const role = roleIn(userId, conv);
  if ((body.messageType ?? 'text') !== 'text') bad('Only text messages can be sent here; files and quotations have their own actions.');
  const text = String(body.text ?? '').trim();
  if (!text) bad('Message text is required.');
  if (text.length > 4000) bad('Message is too long (max 4000 characters).');
  let metadata: Record<string, unknown> = {};
  if (body.metadata != null) {
    if (typeof body.metadata !== 'object' || Array.isArray(body.metadata)) bad('metadata must be an object.');
    if (JSON.stringify(body.metadata).length > 4000) bad('metadata is too large.');
    metadata = body.metadata;
  }
  const row = await insertMessage(db, {
    conversation_id: conv.id, sender_id: userId, sender_role: role, message_type: 'text', text, content: text, metadata,
  });
  return { ok: true, message: { ...mapMessageRow(row), clientTempId: optionalText(body.clientTempId, 80) ?? undefined } };
}

async function uploadAttachment(req: Request, db: SupabaseClient, userId: string) {
  const params = new URL(req.url).searchParams;
  const conv = await loadConversation(db, params.get('conversationId'));
  const role = roleIn(userId, conv);
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > MAX_UPLOAD_BYTES) throw new HttpError(413, 'File exceeds the 25 MB maximum upload limit.');
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > MAX_UPLOAD_BYTES) throw new HttpError(413, 'File exceeds the 25 MB maximum upload limit.');

  const kindParam = params.get('kind');
  const expectedKind = kindParam === 'pdf' || kindParam === 'image' ? kindParam : undefined;
  const fileName = cleanText(params.get('fileName'), 200);
  const v = validateChatAttachmentUpload({ bytes, fileName, mimeType: params.get('mimeType'), expectedKind });
  if (!v.ok || !v.kind || !v.normalizedExt || !v.normalizedMime) bad(v.error || 'Unsupported attachment.');

  const safeName = sanitizeStorageFileName(fileName, v.normalizedExt!);
  const path = buildChatAttachmentStoragePath({
    conversationId: conv.id, kind: v.kind!, uniqueId: `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`, ext: v.normalizedExt!,
  });
  const up = await db.storage.from(BUSINESS_CHAT_BUCKET).upload(path, bytes, { contentType: v.normalizedMime, upsert: false });
  if (up.error) throw new HttpError(403, 'You cannot upload files to this conversation.');
  const signed = await db.storage.from(BUSINESS_CHAT_BUCKET).createSignedUrl(path, SIGNED_URL_TTL_SECONDS);

  const attachment = {
    path, name: safeName, mimeType: v.normalizedMime, size: bytes.length, kind: v.kind, signedUrl: signed.data?.signedUrl ?? null,
  };
  let message: Record<string, unknown> | undefined;
  if (params.get('sendAsMessage') !== 'false') {
    const caption = cleanText(params.get('caption'), 1000);
    let row;
    try {
      row = await insertMessage(db, {
        conversation_id: conv.id, sender_id: userId, sender_role: role, message_type: v.kind,
        text: caption || safeName, content: caption || safeName,
        attachment_path: path, attachment_name: safeName, attachment_mime_type: v.normalizedMime, attachment_size: bytes.length,
      });
    } catch (err) {
      // Best effort: do not leave an unreferenced file behind (storage policy may not allow participants to delete).
      await db.storage.from(BUSINESS_CHAT_BUCKET).remove([path]).catch(() => undefined);
      throw err;
    }
    message = { ...mapMessageRow(row), clientTempId: optionalText(params.get('clientTempId'), 80) ?? undefined };
  }
  return { ok: true, attachment, message };
}

async function signedUrl(db: SupabaseClient, body: Record<string, any>) {
  const conv = await loadConversation(db, body.conversationId);
  if (!isAttachmentPathInConversation(body.attachmentPath, conv.id)) bad('Attachment does not belong to this conversation.');
  const downloadName = optionalText(body.downloadName, 120)?.replace(/[^A-Za-z0-9._ -]/g, '_');
  const { data, error } = await db.storage.from(BUSINESS_CHAT_BUCKET)
    .createSignedUrl(body.attachmentPath, SIGNED_URL_TTL_SECONDS, downloadName ? { download: downloadName } : undefined);
  if (error || !data?.signedUrl) throw new HttpError(404, 'Attachment not found.');
  return { ok: true, signedUrl: data.signedUrl, expiresInSeconds: SIGNED_URL_TTL_SECONDS };
}

async function listQuotations(db: SupabaseClient, body: Record<string, any>) {
  const conv = await loadConversation(db, body.conversationId);
  const { data, error } = await db.from('new_business_chat_quotations').select('*').eq('conversation_id', conv.id)
    .order('created_at', { ascending: false });
  if (error) throw dbError(error, 'Unable to load quotations.');
  return { ok: true, quotations: (data ?? []).map(mapQuotationRow) };
}

function attachmentField(body: Record<string, any>, key: string, convId: string): string | null {
  const v = body[key];
  if (v == null || v === '') return null;
  if (!isAttachmentPathInConversation(v, convId)) bad('Attachment must be in this conversation\'s folder.');
  return String(v);
}

async function createQuotation(db: SupabaseClient, userId: string, body: Record<string, any>) {
  const conv = await loadConversation(db, body.conversationId);
  const role = roleIn(userId, conv);
  const materialName = cleanText(body.materialName, 120);
  if (!materialName) bad('Material name is required.');
  const requiredQuantity = amount(body.requiredQuantity, 'requiredQuantity');
  if (!requiredQuantity || requiredQuantity <= 0) bad('Required quantity must be greater than zero.');
  const quotedPrice = amount(body.quotedPricePerUnit, 'quotedPricePerUnit');
  const availableQty = amount(body.availableQuantity, 'availableQuantity');
  if (role === 'supplier' && (!quotedPrice || !availableQty)) bad('A formal quotation needs a price per unit and available quantity.');

  const status: QuotationStatus = role === 'supplier' ? 'Quoted' : body.asDraft === true ? 'Draft' : 'Sent';
  const { data: q, error } = await db.from('new_business_chat_quotations').insert({
    id: 'x', // replaced by new_quotation_guard, which also fixes participants and role-specific fields
    conversation_id: conv.id,
    manufacturer_user_id: conv.manufacturer_user_id,
    supplier_user_id: conv.supplier_user_id,
    material_name: materialName,
    required_quantity: requiredQuantity,
    unit: cleanText(body.unit, 20) || 'kg',
    required_grade: cleanText(body.requiredGrade, 60) || 'Grade A',
    expected_price: amount(body.expectedPrice, 'expectedPrice'),
    purchase_date: dateOnly(body.purchaseDate, 'purchaseDate'),
    expected_delivery_date: dateOnly(body.expectedDeliveryDate, 'expectedDeliveryDate'),
    additional_requirements: optionalText(body.additionalRequirements, 1000),
    spec_attachment_path: attachmentField(body, 'specAttachmentPath', conv.id),
    spec_attachment_name: optionalText(body.specAttachmentName, 120),
    spec_attachment_mime_type: optionalText(body.specAttachmentMimeType, 60),
    spec_attachment_size: amount(body.specAttachmentSize, 'specAttachmentSize'),
    quoted_price_per_unit: quotedPrice,
    available_quantity: availableQty,
    quoted_grade: optionalText(body.quotedGrade, 60),
    delivery_commitment: optionalText(body.deliveryCommitment, 300),
    additional_terms: optionalText(body.additionalTerms, 1000),
    quote_pdf_path: attachmentField(body, 'quotePdfPath', conv.id),
    quote_pdf_name: optionalText(body.quotePdfName, 120),
    quote_pdf_mime_type: optionalText(body.quotePdfMimeType, 60),
    quote_pdf_size: amount(body.quotePdfSize, 'quotePdfSize'),
    status,
  }).select('*').single();
  if (error || !q) throw dbError(error, 'Unable to submit quotation request.');

  const quotation = mapQuotationRow(q);
  if (quotation.status === 'Draft') return { ok: true, quotation };
  const isQuote = quotation.status === 'Quoted';
  const summary = isQuote
    ? `Quotation submitted for ${quotation.materialName}: Rs. ${quotation.quotedPricePerUnit}/${quotation.unit}`
    : `Quotation requested for ${quotation.materialName} (${quotation.requiredQuantity} ${quotation.unit})`;
  const msg = await insertMessage(db, {
    conversation_id: conv.id, sender_id: userId, sender_role: role,
    message_type: isQuote ? 'quotation_response' : 'quotation_request', text: summary, content: summary, quotation_id: quotation.id,
  });
  return { ok: true, quotation, message: { ...mapMessageRow(msg), quotation } };
}

async function respondQuotation(db: SupabaseClient, userId: string, body: Record<string, any>) {
  const existing = await loadQuotation(db, body.quotationId);
  const role = roleIn(userId, existing);
  const check = validateQuotationTransition({
    currentStatus: normalizeQuotationStatus(existing.status) as QuotationStatus, targetStatus: 'Quoted', actorRole: role,
  });
  if (!check.ok) throw new HttpError(check.httpStatus, check.error || 'Invalid quotation transition.');
  const price = amount(body.quotedPricePerUnit, 'quotedPricePerUnit');
  const qty = amount(body.availableQuantity, 'availableQuantity');
  if (!price || price <= 0) bad('Quoted price per unit must be greater than zero.');
  if (!qty || qty <= 0) bad('Available quantity must be greater than zero.');

  const { data: updated, error } = await db.from('new_business_chat_quotations').update({
    quoted_price_per_unit: price,
    available_quantity: qty,
    quoted_grade: optionalText(body.quotedGrade, 60) ?? existing.required_grade,
    delivery_commitment: optionalText(body.deliveryCommitment, 300),
    additional_terms: optionalText(body.additionalTerms, 1000),
    quote_pdf_path: attachmentField(body, 'quotePdfPath', existing.conversation_id),
    quote_pdf_name: optionalText(body.quotePdfName, 120),
    quote_pdf_mime_type: optionalText(body.quotePdfMimeType, 60),
    quote_pdf_size: amount(body.quotePdfSize, 'quotePdfSize'),
    status: 'Quoted',
    responded_at: new Date().toISOString(),
  }).eq('id', existing.id).select('*').single();
  if (error || !updated) throw dbError(error, 'Unable to submit quotation response.');

  const quotation = mapQuotationRow(updated);
  const summary = `Quoted Rs. ${quotation.quotedPricePerUnit}/${quotation.unit} for ${quotation.materialName} (${quotation.availableQuantity} ${quotation.unit} available)`;
  const msg = await insertMessage(db, {
    conversation_id: quotation.conversationId, sender_id: userId, sender_role: 'supplier',
    message_type: 'quotation_response', text: summary, content: summary, quotation_id: quotation.id,
  });
  return { ok: true, quotation, message: { ...mapMessageRow(msg), quotation } };
}

async function updateQuotationStatus(db: SupabaseClient, userId: string, body: Record<string, any>) {
  const existing = await loadQuotation(db, body.quotationId);
  const role = roleIn(userId, existing);
  const target = String(body.status ?? '');
  if (!(QUOTATION_TARGET_STATUSES as readonly string[]).includes(target)) bad('Unknown quotation status.');
  const check = validateQuotationTransition({
    currentStatus: normalizeQuotationStatus(existing.status) as QuotationStatus, targetStatus: target as QuotationStatus, actorRole: role,
  });
  if (!check.ok) throw new HttpError(check.httpStatus, check.error || 'Invalid quotation transition.');

  const patch: Record<string, unknown> = { status: target };
  if (target === 'Accepted' || target === 'Rejected') patch.decided_at = new Date().toISOString();
  const { error } = await db.from('new_business_chat_quotations').update(patch).eq('id', existing.id);
  if (error) throw dbError(error, 'Unable to update quotation status.');
  // Re-read: the purchase order link is written by the new_quotation_after trigger after the update.
  const fresh = await loadQuotation(db, existing.id);
  const quotation = mapQuotationRow(fresh);
  return { ok: true, quotation, createdPurchaseOrderId: quotation.linkedPurchaseOrderId };
}

// ------------------------------------------------------------------------------------------------ entry

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
    const { user } = await requireUser(req);
    const db = getUserClient(req);
    const contentType = (req.headers.get('content-type') ?? '').toLowerCase();

    // Binary uploads carry the action in the query string; everything else is JSON.
    if (!contentType.includes('application/json')) {
      if (new URL(req.url).searchParams.get('action') !== 'upload_attachment') bad('Unknown or missing action.');
      return json(200, await uploadAttachment(req, db, user.id));
    }

    const body = await readBody(req);
    const action = parseChatAction(body.action);
    if (!action) bad('Unknown or missing action.');
    switch (action) {
      case 'suppliers_directory': return json(200, await suppliersDirectory(db, body));
      case 'resolve_manufacturers': return json(200, await resolveManufacturers(db, user.id, body));
      case 'list_conversations': return json(200, await listConversations(db, user.id, body));
      case 'open_conversation': return json(200, await openConversation(db, user.id, body));
      case 'archive_conversation': return json(200, await archiveConversation(db, body));
      case 'list_messages': return json(200, await listMessages(db, body));
      case 'send_message': return json(200, await sendMessage(db, user.id, body));
      case 'signed_url': return json(200, await signedUrl(db, body));
      case 'list_quotations': return json(200, await listQuotations(db, body));
      case 'create_quotation': return json(200, await createQuotation(db, user.id, body));
      case 'respond_quotation': return json(200, await respondQuotation(db, user.id, body));
      case 'update_quotation_status': return json(200, await updateQuotationStatus(db, user.id, body));
      case 'upload_attachment': bad('Send attachments as a binary POST with action=upload_attachment in the query string.');
    }
    bad('Unknown or missing action.');
  } catch (err) {
    return handleError(err);
  }
});

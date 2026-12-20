// PicklePro · new-business-chat · pure helpers (no imports).
// Used by index.ts and unit-tested from services/newChatEdgeRules.test.ts. Row mappers produce exactly the
// camelCase shapes the client (services/newBusinessChatService.ts) builds in its own direct-table path, so the
// screens see the same objects whichever path served them.

export const CHAT_ACTIONS = [
  'suppliers_directory',
  'resolve_manufacturers',
  'list_conversations',
  'open_conversation',
  'archive_conversation',
  'list_messages',
  'send_message',
  'upload_attachment',
  'signed_url',
  'list_quotations',
  'create_quotation',
  'respond_quotation',
  'update_quotation_status',
] as const;
export type ChatAction = (typeof CHAT_ACTIONS)[number];

export function parseChatAction(raw: unknown): ChatAction | null {
  const a = String(raw ?? '').trim();
  return (CHAT_ACTIONS as readonly string[]).includes(a) ? (a as ChatAction) : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

/** Conversation / quotation / message ids are server-generated text ids such as "conv-<hex>". */
const SAFE_ID_RE = /^[A-Za-z0-9_-]{3,80}$/;
export function isSafeId(v: unknown): v is string {
  return typeof v === 'string' && SAFE_ID_RE.test(v);
}

export const DEFAULT_PAGE_SIZE = 30;
export const MAX_PAGE_SIZE = 50;
export function clampPageSize(v: unknown): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(n, MAX_PAGE_SIZE);
}

/** Returns null for "no cursor", 'invalid' for a malformed one, else a validated cursor. */
export function parseCursor(beforeCreatedAt: unknown, beforeId: unknown): { createdAt: string; id: string | null } | null | 'invalid' {
  if (beforeCreatedAt == null || beforeCreatedAt === '') return null;
  const s = String(beforeCreatedAt);
  const t = Date.parse(s);
  if (!Number.isFinite(t) || s.length > 40) return 'invalid';
  if (beforeId != null && beforeId !== '' && !isSafeId(beforeId)) return 'invalid';
  return { createdAt: new Date(t).toISOString(), id: beforeId ? String(beforeId) : null };
}

/** PostgREST `or` filter for keyset pagination on (created_at desc, id desc). Values are validated first. */
export function cursorOrFilter(c: { createdAt: string; id: string | null }): string {
  return c.id
    ? `created_at.lt.${c.createdAt},and(created_at.eq.${c.createdAt},id.lt.${c.id})`
    : `created_at.lt.${c.createdAt}`;
}

/** An attachment path must sit in the conversation's own images/ or documents/ folder. */
export function isAttachmentPathInConversation(path: unknown, conversationId: string): boolean {
  if (typeof path !== 'string' || path.length > 300 || path.includes('..') || path.includes('\\')) return false;
  const parts = path.split('/');
  return parts.length === 3 && parts[0] === conversationId && ['images', 'documents'].includes(parts[1]) && parts[2].length > 0;
}

export function cleanText(v: unknown, max: number): string {
  return String(v ?? '').trim().slice(0, max);
}

export function optionalText(v: unknown, max: number): string | null {
  const s = cleanText(v, max);
  return s ? s : null;
}

/** Optional non-negative finite number; null when absent; 'invalid' when present but not a valid number. */
export function optionalAmount(v: unknown): number | null | 'invalid' {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n < 1e12 ? n : 'invalid';
}

/** Optional ISO date (YYYY-MM-DD or full timestamp); null when absent; 'invalid' otherwise. */
export function optionalDate(v: unknown): string | null | 'invalid' {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v);
  if (s.length > 40 || !Number.isFinite(Date.parse(s))) return 'invalid';
  return s;
}

export const QUOTATION_TARGET_STATUSES = ['Sent', 'Viewed', 'Quoted', 'Negotiating', 'Accepted', 'Rejected', 'Expired'] as const;

export function normalizeQuotationStatus(raw: unknown): string {
  const s = String(raw ?? '').trim().toLowerCase();
  const map: Record<string, string> = {
    draft: 'Draft', sent: 'Sent', viewed: 'Viewed', quoted: 'Quoted', negotiating: 'Negotiating',
    accepted: 'Accepted', rejected: 'Rejected', expired: 'Expired',
  };
  return map[s] ?? 'Sent';
}

function normalizePaymentStatus(raw: unknown): string {
  const s = String(raw ?? '').trim().toUpperCase();
  if (['PAID', 'CAPTURED', 'SUCCESS'].includes(s)) return 'PAID';
  if (s === 'CANCELED') return 'CANCELLED';
  return ['CREATED', 'PENDING', 'AUTHORIZED', 'FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED'].includes(s) ? s : 'CREATED';
}

/** Clock label. The client re-derives it in the device's own time zone; this is a sensible default for India. */
export function formatClock(iso: string, timeZone = 'Asia/Kolkata'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone });
  } catch {
    return d.toISOString().slice(11, 16);
  }
}

const MESSAGE_TYPES = ['text', 'image', 'pdf', 'quotation_request', 'quotation_response', 'payment_request', 'system'];
const DELIVERY = ['sending', 'sent', 'delivered', 'read', 'failed'];

export function mapConversationRow(row: any) {
  const updatedAt = String(row.updated_at || row.last_message_at || row.created_at || new Date().toISOString());
  const preview = String(row.last_message_preview ?? row.last_message ?? '');
  return {
    id: String(row.id),
    manufacturerUserId: String(row.manufacturer_user_id ?? ''),
    manufacturerName: String(row.manufacturer_name || 'Manufacturer Partner'),
    manufacturerVerified: row.manufacturer_verified !== false,
    supplierUserId: String(row.supplier_user_id ?? ''),
    supplierName: String(row.supplier_name || 'Verified Supplier'),
    supplierVerified: row.supplier_verified !== false,
    requestId: String(row.request_id || 'DIRECT'),
    isDirectChat: Boolean(row.is_direct_chat) || String(row.request_id || '').toUpperCase() === 'DIRECT',
    ingredientName: String(row.ingredient_name || 'Direct Business Inquiry'),
    requiredQuantity: Number(row.required_quantity ?? 0),
    unit: String(row.unit || 'kg'),
    deliveryLocation: String(row.delivery_location || ''),
    ingredientListingId: row.ingredient_listing_id ? String(row.ingredient_listing_id) : null,
    requirementId: row.requirement_id ? String(row.requirement_id) : null,
    desiredPurchaseDate: row.desired_purchase_date ? String(row.desired_purchase_date) : null,
    desiredDeliveryDate: row.desired_delivery_date ? String(row.desired_delivery_date) : null,
    godownName: row.godown_name ? String(row.godown_name) : null,
    supplierCity: row.supplier_city ? String(row.supplier_city) : null,
    supplierState: row.supplier_state ? String(row.supplier_state) : null,
    conversationStatus: row.conversation_status === 'archived' ? 'archived' : 'active',
    lastMessageId: row.last_message_id ? String(row.last_message_id) : null,
    lastMessage: preview,
    lastMessagePreview: preview,
    lastMessageAt: String(row.last_message_at || updatedAt),
    updatedAt,
    createdAt: row.created_at ? String(row.created_at) : updatedAt,
  };
}

export function mapMessageRow(row: any) {
  const createdIso = String(row.created_at || row.timestamp || new Date().toISOString());
  const content = String(row.content ?? row.text ?? '');
  const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const rawType = String(row.message_type ?? 'text');
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    senderId: String(row.sender_id),
    senderRole: row.sender_role === 'supplier' ? 'supplier' : 'manufacturer',
    messageType: meta.cardType === 'payment_request' ? 'payment_request' : MESSAGE_TYPES.includes(rawType) ? rawType : 'text',
    text: content,
    content,
    attachmentPath: row.attachment_path ? String(row.attachment_path) : null,
    attachmentName: row.attachment_name ? String(row.attachment_name) : null,
    attachmentMimeType: row.attachment_mime_type ? String(row.attachment_mime_type) : null,
    attachmentSize: row.attachment_size != null ? Number(row.attachment_size) : null,
    metadata: meta,
    quotationId: row.quotation_id ? String(row.quotation_id) : null,
    quotation: null as any,
    deliveryStatus: DELIVERY.includes(String(row.delivery_status ?? 'sent')) ? String(row.delivery_status) : 'sent',
    timestamp: formatClock(createdIso),
    createdAtIso: createdIso,
    editedAt: row.edited_at ? String(row.edited_at) : null,
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
  };
}

export function mapQuotationRow(row: any) {
  const num = (v: unknown) => (v != null ? Number(v) : null);
  const str = (v: unknown) => (v ? String(v) : null);
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    requirementId: str(row.requirement_id),
    manufacturerUserId: String(row.manufacturer_user_id),
    supplierUserId: String(row.supplier_user_id),
    materialName: String(row.material_name ?? ''),
    requiredQuantity: Number(row.required_quantity ?? 0),
    unit: String(row.unit ?? 'kg'),
    requiredGrade: String(row.required_grade ?? 'Premium'),
    expectedPrice: num(row.expected_price),
    purchaseDate: str(row.purchase_date),
    expectedDeliveryDate: str(row.expected_delivery_date),
    additionalRequirements: str(row.additional_requirements),
    specAttachmentPath: str(row.spec_attachment_path),
    specAttachmentName: str(row.spec_attachment_name),
    specAttachmentMimeType: str(row.spec_attachment_mime_type),
    specAttachmentSize: num(row.spec_attachment_size),
    quotedPricePerUnit: num(row.quoted_price_per_unit),
    availableQuantity: num(row.available_quantity),
    quotedGrade: str(row.quoted_grade),
    deliveryCommitment: str(row.delivery_commitment),
    additionalTerms: str(row.additional_terms),
    quotePdfPath: str(row.quote_pdf_path),
    quotePdfName: str(row.quote_pdf_name),
    quotePdfMimeType: str(row.quote_pdf_mime_type),
    quotePdfSize: num(row.quote_pdf_size),
    status: normalizeQuotationStatus(row.status),
    linkedPurchaseOrderId: str(row.linked_purchase_order_id),
    expiresAt: str(row.expires_at),
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
    respondedAt: str(row.responded_at),
    decidedAt: str(row.decided_at),
  };
}

/** Read-only display mapping of payment-request rows already visible to the caller (no payment logic here). */
export function mapPaymentRequestRow(row: any) {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    purchaseOrderId: String(row.purchase_order_id),
    supplierUserId: String(row.supplier_user_id),
    supplierName: String(row.supplier_name ?? 'Verified Supplier'),
    manufacturerUserId: String(row.manufacturer_user_id),
    manufacturerName: String(row.manufacturer_name ?? 'Manufacturer Partner'),
    productName: String(row.product_name ?? 'Raw Material'),
    quantity: Number(row.quantity ?? 0),
    unit: String(row.unit ?? 'kg'),
    agreedAmountInr: Number(row.agreed_amount_inr ?? 0),
    amountPaise: Number(row.amount_paise ?? 0),
    currency: 'INR',
    description: String(row.description ?? ''),
    remarks: row.remarks ? String(row.remarks) : null,
    razorpayMode: row.razorpay_mode === 'live' ? 'live' : 'test',
    razorpayOrderId: String(row.razorpay_order_id ?? ''),
    razorpayPaymentId: row.razorpay_payment_id ? String(row.razorpay_payment_id) : null,
    razorpaySignatureVerified: Boolean(row.razorpay_signature_verified),
    razorpayQrCodeId: row.razorpay_qr_code_id ? String(row.razorpay_qr_code_id) : null,
    razorpayQrImageUrl: row.razorpay_qr_image_url ? String(row.razorpay_qr_image_url) : null,
    paymentMethod: row.payment_method ? String(row.payment_method) : null,
    status: normalizePaymentStatus(row.status),
    failureReason: row.failure_reason ? String(row.failure_reason) : null,
    chatMessageId: row.chat_message_id ? String(row.chat_message_id) : null,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    paidAt: row.paid_at ? String(row.paid_at) : null,
    cancelledAt: row.cancelled_at ? String(row.cancelled_at) : null,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

export function mapDirectoryRow(row: any) {
  return {
    supplierUserId: String(row.supplier_user_id),
    businessName: String(row.supplier_name || 'Verified Supplier'),
    contactPerson: '',
    city: String(row.city || ''),
    state: String(row.state || ''),
    supplierType: String(row.supplier_type || 'Raw Ingredient Supplier'),
    verified: true,
  };
}

/** Resolves the two participants for open_conversation. The caller must be one of them. */
export function resolveParticipants(callerId: string, input: { manufacturerUserId?: unknown; supplierUserId?: unknown }):
  { manufacturerUserId: string; supplierUserId: string } | null {
  let mfg = isUuid(input.manufacturerUserId) ? String(input.manufacturerUserId) : '';
  let sup = isUuid(input.supplierUserId) ? String(input.supplierUserId) : '';
  if (!mfg && sup && sup !== callerId) mfg = callerId;
  if (!sup && mfg && mfg !== callerId) sup = callerId;
  if (!mfg || !sup || mfg === sup || (callerId !== mfg && callerId !== sup)) return null;
  return { manufacturerUserId: mfg, supplierUserId: sup };
}

/** Context key for a conversation: DIRECT, or the request / requirement / listing it is about. */
export function conversationRequestId(input: { isDirectChat?: unknown; requestId?: unknown; requirementId?: unknown; ingredientListingId?: unknown }): string {
  if (input.isDirectChat === true || String(input.requestId ?? '').toUpperCase() === 'DIRECT') return 'DIRECT';
  const raw = String(input.requestId || input.requirementId || input.ingredientListingId || 'DIRECT').trim();
  return /^[A-Za-z0-9_.:-]{1,100}$/.test(raw) ? raw : 'DIRECT';
}

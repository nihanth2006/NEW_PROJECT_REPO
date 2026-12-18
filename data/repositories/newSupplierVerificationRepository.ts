/**
 * PicklePro Phase 1 · Supplier document verification (Supabase only).
 *
 * Supplier side: view status, upload documents, correct details, submit / resubmit.
 * Admin side: list applications, open documents via short-lived signed URLs,
 * verify individual documents, approve / reject / request corrections.
 * Every state change goes through SECURITY DEFINER RPCs that re-check the caller's
 * role server-side and write the audit trail; the client never writes status fields.
 */
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import { createSignedSupplierDocUrl } from '@/lib/supabaseStorage';
import {
  dbStatusesForAdminFilter,
  normalizeDbVerificationStatus,
  type DbVerificationStatus,
  type SupplierDocType,
} from '@/services/newVerificationStatusRules';

export type SupplierAdminAction =
  | 'start_review'
  | 'approve'
  | 'reject'
  | 'request_docs'
  | 'suspend'
  | 'reactivate';

export type SupplierDocVerificationStatus = 'Uploaded' | 'Verified' | 'Needs Resubmission';

export interface SupplierApplication {
  id: string;
  orgName: string;
  supplierType: string;
  contactPerson: string;
  email: string;
  mobile: string;
  aadhaarLast4: string;
  aadhaarVerified: boolean;
  accountHolderName: string;
  bankName: string;
  accountNumber: string;
  ifscCode: string;
  branchName: string;
  city: string;
  district: string;
  state: string;
  pinCode: string;
  gstin: string;
  panNumber: string;
  fssaiOrRegNo: string;
  description: string;
  status: DbVerificationStatus;
  rejectionReason: string;
  requestedDocsNote: string;
  adminNotes: string;
  submittedAt?: string;
  reviewedAt?: string;
  approvedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SupplierVerificationDocument {
  id: string;
  supplierId: string;
  docType: SupplierDocType;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  storagePath: string;
  verificationStatus: SupplierDocVerificationStatus;
  adminNote: string;
  reviewedAt?: string;
  uploadedAt: string;
}

export interface SupplierAuditEntry {
  id: string;
  supplierId: string;
  actorUserId?: string;
  actorRole: 'supplier' | 'admin' | 'system';
  actorName: string;
  action: string;
  fromStatus?: string;
  toStatus?: string;
  note: string;
  createdAt: string;
}

export interface SupplierApplicationDetail {
  application: SupplierApplication;
  documents: SupplierVerificationDocument[];
  auditLogs: SupplierAuditEntry[];
}

function mapApplication(r: any): SupplierApplication {
  return {
    id: r.id,
    orgName: r.org_name ?? '',
    supplierType: r.supplier_type ?? 'Farmer Producer Organization',
    contactPerson: r.contact_person ?? '',
    email: r.email ?? '',
    mobile: r.mobile ?? '',
    aadhaarLast4: r.aadhaar_last4 ?? '',
    aadhaarVerified: Boolean(r.aadhaar_verified),
    accountHolderName: r.account_holder_name ?? '',
    bankName: r.bank_name ?? '',
    accountNumber: r.account_number ?? '',
    ifscCode: r.ifsc_code ?? '',
    branchName: r.branch_name ?? '',
    city: r.city ?? '',
    district: r.district ?? '',
    state: r.state ?? '',
    pinCode: r.pin_code ?? '',
    gstin: r.gstin ?? '',
    panNumber: r.pan_number ?? '',
    fssaiOrRegNo: r.fssai_or_reg_no ?? '',
    description: r.description ?? '',
    status: normalizeDbVerificationStatus(r.verification_status),
    rejectionReason: r.rejection_reason ?? '',
    requestedDocsNote: r.requested_docs_note ?? '',
    adminNotes: r.admin_notes ?? '',
    submittedAt: r.submitted_at ?? undefined,
    reviewedAt: r.reviewed_at ?? undefined,
    approvedAt: r.approved_at ?? undefined,
    createdAt: r.created_at ?? undefined,
    updatedAt: r.updated_at ?? undefined,
  };
}

function mapDocument(r: any): SupplierVerificationDocument {
  return {
    id: r.id,
    supplierId: r.supplier_id,
    docType: r.doc_type as SupplierDocType,
    fileName: r.file_name ?? '',
    mimeType: r.mime_type ?? '',
    fileSizeBytes: Number(r.file_size_bytes ?? 0),
    storagePath: r.storage_path,
    verificationStatus: (r.verification_status as SupplierDocVerificationStatus) ?? 'Uploaded',
    adminNote: r.admin_note ?? '',
    reviewedAt: r.reviewed_at ?? undefined,
    uploadedAt: r.uploaded_at ?? '',
  };
}

function mapAudit(r: any): SupplierAuditEntry {
  return {
    id: r.id,
    supplierId: r.supplier_id,
    actorUserId: r.actor_user_id ?? undefined,
    actorRole: r.actor_role === 'admin' ? 'admin' : r.actor_role === 'system' ? 'system' : 'supplier',
    actorName: r.actor_name ?? '',
    action: r.action ?? '',
    fromStatus: r.from_status ?? undefined,
    toStatus: r.to_status ?? undefined,
    note: r.note ?? '',
    createdAt: r.created_at ?? '',
  };
}

async function currentUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getUser();
  return data.user?.id ?? null;
}

async function loadDetail(supplierId: string): Promise<{ detail: SupplierApplicationDetail | null; error?: string }> {
  if (!supabase) return { detail: null, error: 'Supabase is not configured' };
  const [appRes, docsRes, auditRes] = await Promise.all([
    supabase.from('supplier_profiles').select('*').eq('id', supplierId).maybeSingle(),
    supabase
      .from('supplier_documents')
      .select('*')
      .eq('supplier_id', supplierId)
      .is('superseded_at', null)
      .order('uploaded_at', { ascending: false }),
    supabase
      .from('supplier_audit_logs')
      .select('*')
      .eq('supplier_id', supplierId)
      .order('created_at', { ascending: false }),
  ]);
  if (appRes.error) return { detail: null, error: appRes.error.message };
  if (!appRes.data) return { detail: null, error: 'Supplier registration not found' };
  return {
    detail: {
      application: mapApplication(appRes.data),
      documents: !docsRes.error && docsRes.data ? docsRes.data.map(mapDocument) : [],
      auditLogs: !auditRes.error && auditRes.data ? auditRes.data.map(mapAudit) : [],
    },
    error: docsRes.error?.message ?? auditRes.error?.message,
  };
}

export const newSupplierVerificationRepository = {
  isConfigured(): boolean {
    return isSupabaseConfigured();
  },

  // ------------------------------- supplier -------------------------------
  async fetchOwnVerificationState(): Promise<{ detail: SupplierApplicationDetail | null; error?: string }> {
    const uid = await currentUserId();
    if (!uid) return { detail: null, error: 'Sign in required' };
    return loadDetail(uid);
  },

  /** Optional business details; locked by the server once submitted (until corrections are requested). */
  async saveOwnDetails(patch: {
    city?: string;
    district?: string;
    state?: string;
    pinCode?: string;
    gstin?: string;
    panNumber?: string;
    fssaiOrRegNo?: string;
    description?: string;
  }): Promise<{ application: SupplierApplication | null; error?: string }> {
    if (!supabase) return { application: null, error: 'Supabase is not configured' };
    const uid = await currentUserId();
    if (!uid) return { application: null, error: 'Sign in required' };
    const payload: Record<string, string> = {};
    if (patch.city !== undefined) payload.city = patch.city.trim();
    if (patch.district !== undefined) payload.district = patch.district.trim();
    if (patch.state !== undefined) payload.state = patch.state.trim();
    if (patch.pinCode !== undefined) payload.pin_code = patch.pinCode.trim();
    if (patch.gstin !== undefined) payload.gstin = patch.gstin.trim().toUpperCase();
    if (patch.panNumber !== undefined) payload.pan_number = patch.panNumber.trim().toUpperCase();
    if (patch.fssaiOrRegNo !== undefined) payload.fssai_or_reg_no = patch.fssaiOrRegNo.trim();
    if (patch.description !== undefined) payload.description = patch.description.trim();
    const { data, error } = await supabase
      .from('supplier_profiles')
      .update(payload)
      .eq('id', uid)
      .select('*')
      .single();
    if (error || !data) return { application: null, error: error?.message ?? 'Unable to save details' };
    return { application: mapApplication(data) };
  },

  async saveDocumentRecord(doc: {
    docType: SupplierDocType;
    fileName: string;
    mimeType: string;
    fileSizeBytes: number;
    storagePath: string;
  }): Promise<{ document: SupplierVerificationDocument | null; error?: string }> {
    if (!supabase) return { document: null, error: 'Supabase is not configured' };
    const uid = await currentUserId();
    if (!uid) return { document: null, error: 'Sign in required' };
    const { data, error } = await supabase
      .from('supplier_documents')
      .insert({
        supplier_id: uid,
        doc_type: doc.docType,
        file_name: doc.fileName,
        mime_type: doc.mimeType,
        file_size_bytes: doc.fileSizeBytes,
        storage_path: doc.storagePath,
      })
      .select('*')
      .single();
    if (error || !data) return { document: null, error: error?.message ?? 'Unable to record document' };
    return { document: mapDocument(data) };
  },

  async submitApplication(note = ''): Promise<{ application: SupplierApplication | null; error?: string }> {
    if (!supabase) return { application: null, error: 'Supabase is not configured' };
    const { data, error } = await supabase.rpc('submit_supplier_application', { p_note: note });
    if (error || !data) return { application: null, error: error?.message ?? 'Unable to submit application' };
    return { application: mapApplication(data) };
  },

  async getOwnSignedDocUrl(storagePath: string) {
    return createSignedSupplierDocUrl(storagePath, 60 * 15);
  },

  // -------------------------------- admin ---------------------------------
  async adminListApplications(
    statusFilter?: string
  ): Promise<{ applications: SupplierApplication[]; error?: string }> {
    if (!supabase) return { applications: [], error: 'Supabase is not configured' };
    let query = supabase
      .from('supplier_profiles')
      .select('*')
      .order('submitted_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });
    const statuses = dbStatusesForAdminFilter(statusFilter);
    if (statuses) query = query.in('verification_status', statuses);
    const { data, error } = await query;
    if (error) return { applications: [], error: error.message };
    return { applications: (data ?? []).map(mapApplication) };
  },

  async adminGetApplicationDetail(supplierId: string) {
    return loadDetail(supplierId);
  },

  async adminReviewApplication(params: {
    supplierId: string;
    action: SupplierAdminAction;
    note?: string;
    adminNotes?: string;
  }): Promise<{ application: SupplierApplication | null; error?: string }> {
    if (!supabase) return { application: null, error: 'Supabase is not configured' };
    if (['reject', 'request_docs', 'suspend'].includes(params.action) && !params.note?.trim()) {
      return { application: null, error: 'A clear reason is required for this action.' };
    }
    const { data, error } = await supabase.rpc('admin_review_supplier_application', {
      p_supplier_id: params.supplierId,
      p_action: params.action,
      p_note: params.note?.trim() ?? '',
      p_admin_notes: params.adminNotes !== undefined ? params.adminNotes.trim() : null,
    });
    if (error || !data) return { application: null, error: error?.message ?? 'Unable to update application' };
    return { application: mapApplication(data) };
  },

  async adminSetDocumentStatus(
    documentId: string,
    status: SupplierDocVerificationStatus,
    note = ''
  ): Promise<{ document: SupplierVerificationDocument | null; error?: string }> {
    if (!supabase) return { document: null, error: 'Supabase is not configured' };
    const { data, error } = await supabase.rpc('admin_set_supplier_document_status', {
      p_document_id: documentId,
      p_status: status,
      p_note: note.trim(),
    });
    if (error || !data) return { document: null, error: error?.message ?? 'Unable to update document' };
    return { document: mapDocument(data) };
  },

  async adminGetSignedDocUrl(storagePath: string) {
    return createSignedSupplierDocUrl(storagePath, 60 * 15);
  },
};

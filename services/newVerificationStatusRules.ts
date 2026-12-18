/**
 * PicklePro Phase 1 · verification status rules (pure, framework-free).
 *
 * Supabase stores verification statuses in UPPER_SNAKE_CASE:
 *   DRAFT · PENDING · UNDER_REVIEW · APPROVED · REJECTED · RESUBMISSION_REQUIRED · SUSPENDED
 * The existing UI speaks Title Case ('Draft', 'Under Review', ...). These helpers
 * translate between the two and decide which routes an unapproved business
 * account may open. Authorization itself is enforced by Supabase RLS / RPCs;
 * these rules only keep the UI consistent with what the backend will allow.
 */

export type DbVerificationStatus =
  | 'DRAFT'
  | 'PENDING'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'RESUBMISSION_REQUIRED'
  | 'SUSPENDED';

export type UiManufacturerStatus =
  | 'Draft'
  | 'Pending'
  | 'Under Review'
  | 'Approved'
  | 'Rejected'
  | 'Suspended';

export type UiSupplierStatus = 'Pending' | 'Under Review' | 'Verified' | 'Rejected';

const DB_STATUSES: DbVerificationStatus[] = [
  'DRAFT',
  'PENDING',
  'UNDER_REVIEW',
  'APPROVED',
  'REJECTED',
  'RESUBMISSION_REQUIRED',
  'SUSPENDED',
];

/** Accepts DB values and legacy Title Case values; anything unknown is DRAFT. */
export function normalizeDbVerificationStatus(raw: unknown): DbVerificationStatus {
  const value = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  if (value === 'VERIFIED') return 'APPROVED';
  return (DB_STATUSES as string[]).includes(value) ? (value as DbVerificationStatus) : 'DRAFT';
}

/**
 * RESUBMISSION_REQUIRED is shown as 'Under Review' with a requested-docs note:
 * the existing onboarding status screen already renders that combination as
 * "Additional documents requested" with an upload/resubmit action.
 */
export function toUiManufacturerStatus(raw: unknown): UiManufacturerStatus {
  switch (normalizeDbVerificationStatus(raw)) {
    case 'PENDING':
      return 'Pending';
    case 'UNDER_REVIEW':
    case 'RESUBMISSION_REQUIRED':
      return 'Under Review';
    case 'APPROVED':
      return 'Approved';
    case 'REJECTED':
      return 'Rejected';
    case 'SUSPENDED':
      return 'Suspended';
    default:
      return 'Draft';
  }
}

export function toUiSupplierStatus(raw: unknown): UiSupplierStatus {
  switch (normalizeDbVerificationStatus(raw)) {
    case 'UNDER_REVIEW':
    case 'RESUBMISSION_REQUIRED':
      return 'Under Review';
    case 'APPROVED':
      return 'Verified';
    case 'REJECTED':
    case 'SUSPENDED':
      return 'Rejected';
    default:
      return 'Pending';
  }
}

/** Admin list filters (UI) -> DB status values. */
export function dbStatusesForAdminFilter(filter: string | undefined | null): DbVerificationStatus[] | null {
  switch (filter) {
    case undefined:
    case null:
    case '':
    case 'All':
      return null;
    case 'Draft':
      return ['DRAFT'];
    case 'Pending':
      return ['PENDING'];
    case 'Under Review':
      return ['UNDER_REVIEW', 'RESUBMISSION_REQUIRED'];
    case 'Approved':
    case 'Verified':
      return ['APPROVED'];
    case 'Rejected':
      return ['REJECTED'];
    case 'Suspended':
      return ['SUSPENDED'];
    case 'Resubmission Required':
      return ['RESUBMISSION_REQUIRED'];
    default:
      return [normalizeDbVerificationStatus(filter)];
  }
}

export function isEditableVerificationStatus(raw: unknown): boolean {
  const s = normalizeDbVerificationStatus(raw);
  return s === 'DRAFT' || s === 'REJECTED' || s === 'RESUBMISSION_REQUIRED';
}

export function isApprovedVerificationStatus(raw: unknown): boolean {
  return normalizeDbVerificationStatus(raw) === 'APPROVED';
}

// ---------------------------------------------------------------------------
// Supplier documents
// ---------------------------------------------------------------------------
export type SupplierDocType =
  | 'gst_certificate'
  | 'pan_card'
  | 'business_registration'
  | 'fssai_certificate'
  | 'bank_proof'
  | 'id_proof'
  | 'other';

export interface SupplierDocSlot {
  type: SupplierDocType;
  label: string;
  hint: string;
}

export const SUPPLIER_DOC_SLOTS: SupplierDocSlot[] = [
  { type: 'pan_card', label: 'PAN Card', hint: 'PAN of the organisation or proprietor' },
  { type: 'bank_proof', label: 'Bank Proof', hint: 'Cancelled cheque or bank passbook page' },
  {
    type: 'business_registration',
    label: 'Business Registration',
    hint: 'FPO / cooperative registration certificate',
  },
  { type: 'gst_certificate', label: 'GST Certificate', hint: 'If GST registered' },
  { type: 'fssai_certificate', label: 'FSSAI Licence', hint: 'If you handle food products' },
  { type: 'id_proof', label: 'Contact Person ID', hint: 'Government ID of the contact person' },
  { type: 'other', label: 'Other Supporting Document', hint: 'Anything else that helps verification' },
];

/** Mirrors public.new_supplier_missing_documents() in Supabase. */
export function requiredSupplierDocTypes(supplierType: string): SupplierDocType[] {
  return supplierType === 'Individual Farmer'
    ? ['pan_card', 'bank_proof']
    : ['pan_card', 'bank_proof', 'business_registration'];
}

export function missingSupplierDocTypes(
  supplierType: string,
  docs: { docType: string; verificationStatus: string }[]
): SupplierDocType[] {
  return requiredSupplierDocTypes(supplierType).filter(
    (req) => !docs.some((d) => d.docType === req && d.verificationStatus !== 'Needs Resubmission')
  );
}

// ---------------------------------------------------------------------------
// Route access for business roles that are not yet approved
// ---------------------------------------------------------------------------
export const SUPPLIER_VERIFICATION_ROUTE = '/supplier/newVerificationStatus';
export const MANUFACTURER_VERIFICATION_ROUTE = '/manufacturer/onboarding-status';

export const SUPPLIER_UNAPPROVED_ALLOWED_ROUTES = [SUPPLIER_VERIFICATION_ROUTE, '/supplier/profile'];
export const MANUFACTURER_UNAPPROVED_ALLOWED_ROUTES = [
  MANUFACTURER_VERIFICATION_ROUTE,
  '/manufacturer/profile',
];
/** Admin-only screens inside the manufacturer route group (administrators keep their
 *  existing access to the rest of that group, e.g. BI dashboard and taste approvals). */
export const ADMIN_ROUTES = ['/manufacturer/admin-approvals', '/manufacturer/newAdminSupplierApprovals'];

function pathMatches(pathname: string, allowed: string[]): boolean {
  return allowed.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

export interface SectionAccessInput {
  section: 'customer' | 'supplier' | 'manufacturer';
  pathname: string;
  isAuthenticated: boolean;
  roles: string[];
  isAdmin: boolean;
  supplierStatus?: string | null;
  manufacturerStatus?: string | null;
}

export type SectionAccessDecision = { allowed: true } | { allowed: false; redirectTo: string };

/** Home route for an account, used when it opens a section it may not use. */
export function homeRouteForRoles(input: Pick<SectionAccessInput, 'roles' | 'isAdmin' | 'supplierStatus' | 'manufacturerStatus'>): string {
  if (input.isAdmin) return '/manufacturer/admin-approvals';
  if (input.roles.includes('manufacturer')) {
    return isApprovedVerificationStatus(input.manufacturerStatus)
      ? '/manufacturer/(tabs)'
      : MANUFACTURER_VERIFICATION_ROUTE;
  }
  if (input.roles.includes('supplier')) {
    return isApprovedVerificationStatus(input.supplierStatus) ? '/supplier/(tabs)' : SUPPLIER_VERIFICATION_ROUTE;
  }
  return '/customer/(tabs)';
}

export function resolveSectionAccess(input: SectionAccessInput): SectionAccessDecision {
  if (!input.isAuthenticated) return { allowed: false, redirectTo: '/auth/login' };
  const home = homeRouteForRoles(input);

  switch (input.section) {
    case 'customer':
      return { allowed: true };

    case 'supplier': {
      if (!input.roles.includes('supplier')) return { allowed: false, redirectTo: home };
      if (isApprovedVerificationStatus(input.supplierStatus)) return { allowed: true };
      return pathMatches(input.pathname, SUPPLIER_UNAPPROVED_ALLOWED_ROUTES)
        ? { allowed: true }
        : { allowed: false, redirectTo: SUPPLIER_VERIFICATION_ROUTE };
    }

    case 'manufacturer': {
      if (input.isAdmin) return { allowed: true };
      if (pathMatches(input.pathname, ADMIN_ROUTES)) return { allowed: false, redirectTo: home };
      if (!input.roles.includes('manufacturer')) return { allowed: false, redirectTo: home };
      if (isApprovedVerificationStatus(input.manufacturerStatus)) return { allowed: true };
      return pathMatches(input.pathname, MANUFACTURER_UNAPPROVED_ALLOWED_ROUTES)
        ? { allowed: true }
        : { allowed: false, redirectTo: MANUFACTURER_VERIFICATION_ROUTE };
    }
  }
}

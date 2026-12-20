// PicklePro · Taste Complaint Detective — Supabase-backed service.
// Customers submit through new_submit_taste_feedback (SECURITY DEFINER: owned + delivered + no duplicates,
// value checks enforced by table constraints). Manufacturers read through new_manufacturer_taste_feedback,
// which returns only their own products' feedback with a stable pseudonym instead of the customer identity,
// and update only the investigation record (never the feedback itself).
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import type { InvestigationStatus, TasteFeedbackSubmission } from '@/types';

export type NewTasteFeedbackInput = Pick<
  TasteFeedbackSubmission,
  | 'orderId'
  | 'productId'
  | 'spiceFeedback'
  | 'sournessFeedback'
  | 'saltinessFeedback'
  | 'oilFeedback'
  | 'sweetnessFeedback'
  | 'additionalIssues'
  | 'overallRating'
  | 'wouldBuyAgain'
  | 'writtenComment'
> & { photoPath?: string };

export function isTasteFeedbackBackendEnabled(): boolean {
  return Boolean(supabase && isSupabaseConfigured());
}

export async function submitTasteFeedbackApi(
  input: NewTasteFeedbackInput
): Promise<{ id: string; categories: TasteFeedbackSubmission['categories']; createdAt: string }> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data, error } = await supabase.rpc('new_submit_taste_feedback', { p_payload: input });
  if (error) throw new Error(error.message || 'Unable to submit taste feedback.');
  return {
    id: String(data?.id ?? ''),
    categories: Array.isArray(data?.categories) ? data.categories : [],
    createdAt: String(data?.createdAt ?? new Date().toISOString()),
  };
}

function mapOwnRow(r: any): TasteFeedbackSubmission {
  return {
    id: String(r.id),
    customerId: String(r.customer_id),
    customerName: '',
    orderId: String(r.order_id),
    productId: String(r.product_id),
    productName: String(r.product_name ?? ''),
    batchRef: r.batch_ref ?? undefined,
    spiceFeedback: r.spice_feedback,
    sournessFeedback: r.sourness_feedback,
    saltinessFeedback: r.saltiness_feedback,
    oilFeedback: r.oil_feedback,
    sweetnessFeedback: r.sweetness_feedback,
    additionalIssues: Array.isArray(r.additional_issues) ? r.additional_issues : [],
    overallRating: Number(r.overall_rating),
    wouldBuyAgain: r.would_buy_again,
    writtenComment: r.written_comment ?? undefined,
    categories: Array.isArray(r.categories) ? r.categories : [],
    investigationStatus: 'New' as InvestigationStatus,
    createdAt: String(r.created_at ?? '').slice(0, 16).replace('T', ' '),
  };
}

/** The signed-in customer's own submissions (RLS: customer_id = auth.uid()). */
export async function fetchMyTasteFeedback(): Promise<TasteFeedbackSubmission[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('new_taste_feedback')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message || 'Unable to load your taste feedback.');
  return (data ?? []).map(mapOwnRow);
}

/** Manufacturer (or admin) view: own products only, customer identity replaced by a pseudonym. */
export async function fetchManufacturerTasteFeedback(): Promise<TasteFeedbackSubmission[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.rpc('new_manufacturer_taste_feedback');
  if (error) throw new Error(error.message || 'Unable to load customer taste feedback.');
  return Array.isArray(data) ? (data as TasteFeedbackSubmission[]) : [];
}

export async function updateTasteInvestigationApi(
  feedbackId: string,
  patch: {
    status?: InvestigationStatus;
    assignedOwner?: string;
    findings?: string;
    possibleCauses?: string[];
    correctiveActions?: string[];
    note?: string;
  }
): Promise<void> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { error } = await supabase.rpc('new_manufacturer_update_taste_investigation', {
    p_feedback_id: feedbackId,
    p_status: patch.status ?? null,
    p_assigned_owner: patch.assignedOwner ?? null,
    p_findings: patch.findings ?? null,
    p_possible_causes: patch.possibleCauses ?? null,
    p_corrective_actions: patch.correctiveActions ?? null,
    p_note: patch.note ?? null,
  });
  if (error) throw new Error(error.message || 'Unable to update the investigation.');
}

/**
 * Realtime: manufacturers cannot SELECT raw feedback rows (identity protection), so they listen to their own
 * TASTE_FEEDBACK notifications (RLS-scoped to user_id) and refetch through the pseudonymising RPC.
 */
export function subscribeToTasteFeedbackChanges(userId: string, onChange: () => void): () => void {
  if (!supabase || !userId) return () => {};
  const client = supabase;
  const channel = client
    .channel(`new-taste-feedback-${userId}`)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
      (payload: any) => {
        if (payload?.new?.notification_type === 'TASTE_FEEDBACK') onChange();
      }
    )
    .subscribe((status) => {
      // Refetch after (re)connect so nothing missed while disconnected is lost.
      if (status === 'SUBSCRIBED') onChange();
    });
  return () => {
    client.removeChannel(channel);
  };
}

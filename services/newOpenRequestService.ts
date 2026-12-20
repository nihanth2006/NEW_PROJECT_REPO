import { supabase } from '@/lib/supabase';
import {
  isUuid,
  resolveManufacturerDisplayName,
} from './newBusinessChatIdentity';
import { invokeSupabaseEdgeFunction } from './newSupabaseEdgeClient';

export interface ActiveManufacturerContext {
  userId?: string | null;
  companyName?: string | null;
  fullName?: string | null;
}

export interface ResolvedManufacturerInfo {
  companyName: string;
  fullName: string;
}

export interface OpenRequestInput {
  ingredientName: string;
  ingredientCategory: string;
  requiredQuantity: number;
  unit: string;
  qualityGrade?: string;
  specifications?: string;
  preferredSupplierType?: string;
  deliveryLocation: string;
  requiredDeliveryDate: string;
  maximumExpectedPrice?: number;
  additionalInstructions?: string;
}

export interface OpenRequestRecord extends OpenRequestInput {
  id: string;
  manufacturerUserId: string;
  manufacturerName?: string;
  status: 'draft' | 'open' | 'offers_received' | 'accepted' | 'closed' | 'cancelled';
  purchaseOrderId?: string;
  acceptedOfferId?: string;
  publishedAt?: string;
  createdAt: string;
  responseCount?: number;
}

const MANUFACTURER_CACHE_TTL_MS = 60_000;

const manufacturerDirectoryCache = new Map<
  string,
  { info: ResolvedManufacturerInfo; cachedAt: number }
>();

export async function resolveManufacturerDirectory(
  manufacturerIds: string[],
  activeContext?: ActiveManufacturerContext
): Promise<Record<string, ResolvedManufacturerInfo>> {
  const result: Record<string, ResolvedManufacturerInfo> = {};
  const now = Date.now();

  if (
    activeContext?.userId &&
    (activeContext.companyName?.trim() || activeContext.fullName?.trim())
  ) {
    const activeInfo: ResolvedManufacturerInfo = {
      companyName: String(activeContext.companyName ?? '').trim(),
      fullName: String(activeContext.fullName ?? '').trim(),
    };
    manufacturerDirectoryCache.set(activeContext.userId, {
      info: activeInfo,
      cachedAt: now,
    });
    result[activeContext.userId] = activeInfo;
  }

  const uniqueUuidIds = Array.from(
    new Set(manufacturerIds.map((id) => String(id ?? '').trim()).filter(isUuid))
  );

  const missingIds: string[] = [];
  for (const id of uniqueUuidIds) {
    if (result[id]?.companyName) continue;
    const cached = manufacturerDirectoryCache.get(id);
    if (cached && now - cached.cachedAt < MANUFACTURER_CACHE_TTL_MS) {
      result[id] = cached.info;
    } else {
      missingIds.push(id);
    }
  }

  if (missingIds.length === 0 || !supabase) {
    return result;
  }

  try {
    const { data: sessionRes } = await supabase.auth.getSession();
    const token = sessionRes?.session?.access_token;
    const sessionUserId = sessionRes?.session?.user?.id;

    // Anonymous / unauthenticated callers cannot read RLS-protected profiles directly
    if (!token) {
      return result;
    }

    try {
      const edgeRes = await invokeSupabaseEdgeFunction<{
        ok: boolean;
        manufacturers?: Record<string, { companyName?: string; fullName?: string }>;
      }>('new-business-chat', {
        action: 'resolve_manufacturers',
        manufacturerIds: missingIds,
      });

      if (edgeRes.ok && edgeRes.data?.manufacturers) {
        const map = edgeRes.data.manufacturers;
        for (const id of missingIds) {
          const entry = map[id];
          const info: ResolvedManufacturerInfo = {
            companyName: String(entry?.companyName ?? '').trim(),
            fullName: String(entry?.fullName ?? '').trim(),
          };
          result[id] = info;
          manufacturerDirectoryCache.set(id, { info, cachedAt: now });
        }
        return result;
      }
    } catch {
      // Fallback to self-only direct Supabase profile lookup below
    }

    const stillMissing = missingIds.filter(
      (id) => !result[id]?.companyName && !result[id]?.fullName
    );
    if (sessionUserId && stillMissing.includes(sessionUserId)) {
      const [mpRes, cpRes] = await Promise.all([
        supabase
          .from('manufacturer_profiles')
          .select('id, company_name')
          .eq('id', sessionUserId)
          .maybeSingle(),
        supabase
          .from('customer_profiles')
          .select('id, full_name')
          .eq('id', sessionUserId)
          .maybeSingle(),
      ]);

      const info: ResolvedManufacturerInfo = {
        companyName: String(mpRes.data?.company_name ?? '').trim(),
        fullName: String(cpRes.data?.full_name ?? '').trim(),
      };
      result[sessionUserId] = info;
      manufacturerDirectoryCache.set(sessionUserId, { info, cachedAt: now });
    }
  } catch {
    // Preserve existing local fallbacks if network lookup fails
  }

  return result;
}

function toError(error: { message?: string } | null | undefined, fallback: string): string {
  return String(error?.message || fallback);
}

/**
 * Open requests live ONLY in Supabase (new_open_requests / new_open_request_offers).
 * Row-level security decides visibility: a manufacturer sees their own requests, an approved supplier sees
 * published ones. Status transitions, offer counts and PO creation are enforced by database triggers/RPCs.
 */
class NewOpenRequestService {
  private mapRemoteRow(row: any): OpenRequestRecord {
    return {
      id: String(row.id),
      manufacturerUserId: String(row.manufacturer_user_id),
      manufacturerName: row.manufacturer_name ?? undefined,
      ingredientName: row.ingredient_name,
      ingredientCategory: row.ingredient_category,
      requiredQuantity: Number(row.required_quantity),
      unit: row.unit,
      qualityGrade: row.quality_grade ?? undefined,
      specifications: row.specifications ?? undefined,
      preferredSupplierType: row.preferred_supplier_type,
      deliveryLocation: row.delivery_location,
      requiredDeliveryDate: row.required_delivery_date ?? '',
      maximumExpectedPrice: row.maximum_expected_price ? Number(row.maximum_expected_price) : undefined,
      additionalInstructions: row.additional_instructions ?? undefined,
      status: row.status,
      publishedAt: row.published_at ?? undefined,
      createdAt: row.created_at,
      responseCount: Number(row.offers_count ?? 0),
      purchaseOrderId: row.purchase_order_id ?? undefined,
      acceptedOfferId: row.accepted_offer_id ?? undefined,
    };
  }

  async createRequest(
    _userId: string,
    input: OpenRequestInput,
    publish: boolean = true,
    _manufacturerName?: string
  ): Promise<{ ok: boolean; id?: string; error?: string }> {
    if (!supabase) return { ok: false, error: 'Backend is not configured.' };
    // manufacturer_user_id / manufacturer_name are forced server-side from the JWT.
    const { data, error } = await supabase
      .from('new_open_requests')
      .insert({
        ingredient_name: input.ingredientName.trim(),
        ingredient_category: input.ingredientCategory,
        required_quantity: Number(input.requiredQuantity),
        unit: input.unit,
        quality_grade: input.qualityGrade?.trim() || null,
        specifications: input.specifications?.trim() || null,
        preferred_supplier_type: input.preferredSupplierType || 'Any Supplier',
        delivery_location: input.deliveryLocation.trim(),
        required_delivery_date: input.requiredDeliveryDate || null,
        maximum_expected_price: input.maximumExpectedPrice ? Number(input.maximumExpectedPrice) : null,
        additional_instructions: input.additionalInstructions?.trim() || null,
        status: publish ? 'open' : 'draft',
      })
      .select('id')
      .maybeSingle();
    if (error) return { ok: false, error: toError(error, 'Unable to publish open request.') };
    return { ok: true, id: data?.id ? String(data.id) : undefined };
  }

  /** Requests visible to the signed-in user (own requests for manufacturers, published ones for approved suppliers). */
  async getMyRequests(
    _userId?: string,
    _activeContext?: ActiveManufacturerContext
  ): Promise<OpenRequestRecord[]> {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('new_open_requests')
      .select('*')
      .order('created_at', { ascending: false });
    if (error || !data) return [];
    return data.map((r) => this.mapRemoteRow(r));
  }

  async getAllPublishedRequests(activeContext?: ActiveManufacturerContext): Promise<OpenRequestRecord[]> {
    const list = await this.getMyRequests('all', activeContext);
    return list.filter((r) => r.status === 'open' || r.status === 'offers_received');
  }

  /** Allowed (enforced by DB): draft→open/cancelled, open|offers_received→closed/cancelled, accepted→closed. */
  async updateRequestStatus(requestId: string, status: 'open' | 'closed' | 'cancelled'): Promise<{ ok: boolean; error?: string }> {
    if (!supabase) return { ok: false, error: 'Backend is not configured.' };
    const { error } = await supabase.from('new_open_requests').update({ status }).eq('id', requestId);
    return error ? { ok: false, error: toError(error, 'Unable to update request status.') } : { ok: true };
  }

  async submitResponse(requestId: string, _supplierUserId: string, message: string, qty?: number, price?: number): Promise<{ ok: boolean; error?: string }> {
    if (!supabase) return { ok: false, error: 'Backend is not configured.' };
    if (!qty || qty <= 0 || !price || price <= 0) {
      return { ok: false, error: 'Enter the quantity you can supply and your price per unit.' };
    }
    const { error } = await supabase.from('new_open_request_offers').insert({
      request_id: requestId,
      supplier_message: message.trim(),
      offered_quantity: Number(qty),
      offered_price: Number(price),
    });
    return error ? { ok: false, error: toError(error, 'Unable to submit offer.') } : { ok: true };
  }

  async getResponsesForRequest(requestId: string): Promise<any[]> {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('new_open_request_offers')
      .select('*')
      .eq('request_id', requestId)
      .order('created_at', { ascending: false });
    return error || !data ? [] : data;
  }

  async withdrawOffer(offerId: string): Promise<{ ok: boolean; error?: string }> {
    if (!supabase) return { ok: false, error: 'Backend is not configured.' };
    const { error } = await supabase.from('new_open_request_offers').update({ status: 'withdrawn' }).eq('id', offerId);
    return error ? { ok: false, error: toError(error, 'Unable to withdraw offer.') } : { ok: true };
  }

  /** Accepts a supplier offer: server opens the chat and creates the purchase order (awaiting payment or credit). */
  async acceptOffer(offerId: string): Promise<{ ok: boolean; purchaseOrderId?: string; conversationId?: string; error?: string }> {
    if (!supabase) return { ok: false, error: 'Backend is not configured.' };
    const { data, error } = await supabase.rpc('new_accept_open_request_offer', { p_offer_id: offerId });
    if (error) return { ok: false, error: toError(error, 'Unable to accept offer.') };
    return { ok: true, purchaseOrderId: data?.purchaseOrderId, conversationId: data?.conversationId };
  }
}

export const newOpenRequestService = new NewOpenRequestService();

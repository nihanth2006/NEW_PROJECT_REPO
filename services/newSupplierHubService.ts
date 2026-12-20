import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { pickLocalFile, uploadFpoMarketplaceMedia } from '@/lib/supabaseStorage';
import {
  GodownInput,
  IngredientFilterInput,
  IngredientImageItem,
  IngredientListingInput,
  IngredientStockLog,
  ManufacturerHubRequirement,
  ManufacturerRequirementInput,
  SupplierGodown,
  SupplierHubDashboardMetrics,
  SupplierHubIngredient,
  SupplierHubRequirementStatus,
  SupplierHubStockStatus,
} from './newSupplierHubRules';
import { invokeSupabaseEdgeFunction } from './newSupabaseEdgeClient';

export interface SupplierGodownWithStats extends SupplierGodown {
  ingredientsCount: number;
  totalAvailableKg: number;
  totalReservedKg: number;
}

export interface SupplierHubRequirementWithSupplier extends ManufacturerHubRequirement {
  supplierBusinessName?: string;
}

export interface HubResponseBase {
  ok: boolean;
  error?: string;
  migrationPending?: boolean;
  migrationFile?: string;
  statusCode?: number;
}

function isMissingTableError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return code === '42P01' || code === 'PGRST205' || msg.includes('could not find the table') || msg.includes('does not exist');
}

function normalizeImageList(raw: unknown): IngredientImageItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item: any) => {
      if (typeof item === 'string') {
        return { path: item, url: item };
      }
      if (item && typeof item === 'object' && typeof item.url === 'string') {
        return {
          path: String(item.path || item.url),
          url: String(item.url),
          name: item.name ? String(item.name) : undefined,
        };
      }
      return null;
    })
    .filter((x): x is IngredientImageItem => Boolean(x));
}

function mapDbGodown(
  row: any,
  stats?: { count: number; available: number; reserved: number }
): SupplierGodownWithStats {
  return {
    id: String(row.id),
    supplierUserId: String(row.supplier_user_id),
    godownName: String(row.godown_name ?? ''),
    address: String(row.address ?? row.address_line ?? ''),
    city: String(row.city ?? ''),
    state: String(row.state ?? ''),
    postalCode: String(row.postal_code ?? row.pincode ?? ''),
    isActive: row.is_active !== false,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? row.created_at ?? new Date().toISOString()),
    ingredientsCount: stats?.count ?? 0,
    totalAvailableKg: stats?.available ?? 0,
    totalReservedKg: stats?.reserved ?? 0,
  };
}

function mapDbIngredient(row: any): SupplierHubIngredient {
  const avail = Number(row.available_quantity_kg ?? 0);
  const resv = Number(row.reserved_quantity_kg ?? 0);
  const rawStatus = String(row.stock_status ?? '');
  const stockStatus: SupplierHubStockStatus =
    rawStatus === 'Reserved' || rawStatus === 'Sold Out' || rawStatus === 'Available'
      ? rawStatus
      : avail <= 0
        ? resv > 0
          ? 'Reserved'
          : 'Sold Out'
        : 'Available';

  return {
    id: String(row.id),
    supplierUserId: String(row.supplier_user_id),
    godownId: String(row.godown_id ?? ''),
    supplierBusinessName: String(row.supplier_business_name || 'Verified Supplier'),
    ingredientName: String(row.ingredient_name ?? ''),
    ingredientCategory: String(row.ingredient_category ?? 'Spices & Chillies'),
    totalQuantityKg: Number(row.total_quantity_kg ?? avail),
    availableQuantityKg: avail,
    reservedQuantityKg: resv,
    soldQuantityKg: Number(row.sold_quantity_kg ?? 0),
    qualityGrade: String(row.quality_grade ?? 'Grade A'),
    customQualitySpecs: String(row.custom_quality_specs ?? ''),
    pricePerKg: row.price_per_kg != null ? Number(row.price_per_kg) : null,
    availableFromDate: String(row.available_from_date ?? new Date().toISOString().slice(0, 10)),
    godownName: String(row.godown_name ?? ''),
    godownAddress: String(row.godown_address ?? ''),
    city: String(row.city ?? ''),
    state: String(row.state ?? ''),
    postalCode: String(row.postal_code ?? ''),
    description: String(row.description ?? ''),
    imageUrls: normalizeImageList(row.image_urls ?? row.images),
    stockStatus,
    isActive: row.is_active !== false,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? row.created_at ?? new Date().toISOString()),
  };
}

function mapDbStockLog(row: any): IngredientStockLog {
  return {
    id: String(row.id),
    ingredientId: String(row.ingredient_id),
    supplierUserId: String(row.supplier_user_id),
    actorUserId: row.actor_user_id ? String(row.actor_user_id) : null,
    changeType: String(row.change_type ?? 'EDITED'),
    deltaKg: Number(row.delta_kg ?? 0),
    previousAvailableKg: Number(row.previous_available_kg ?? 0),
    newAvailableKg: Number(row.new_available_kg ?? 0),
    previousReservedKg: Number(row.previous_reserved_kg ?? 0),
    newReservedKg: Number(row.new_reserved_kg ?? 0),
    referenceRequirementId: row.reference_requirement_id ? String(row.reference_requirement_id) : null,
    note: String(row.note ?? ''),
    createdAt: String(row.created_at ?? new Date().toISOString()),
  };
}

function mapDbRequirement(row: any): SupplierHubRequirementWithSupplier {
  return {
    id: String(row.id),
    manufacturerUserId: String(row.manufacturer_user_id),
    manufacturerBusinessName: String(row.manufacturer_business_name || 'Manufacturer Partner'),
    supplierUserId: String(row.supplier_user_id),
    ingredientListingId: String(row.ingredient_listing_id),
    ingredientName: String(row.ingredient_name ?? ''),
    requiredQuantityKg: Number(row.required_quantity_kg ?? 0),
    requiredQualityGrade: String(row.required_quality_grade ?? ''),
    desiredPurchaseDate: String(row.desired_purchase_date ?? ''),
    desiredDeliveryDate: String(row.desired_delivery_date ?? ''),
    manufacturerDeliveryLocation: String(row.manufacturer_delivery_location ?? ''),
    additionalRequirements: String(row.additional_requirements ?? ''),
    godownName: String(row.godown_name ?? ''),
    supplierCity: String(row.supplier_city ?? ''),
    supplierState: String(row.supplier_state ?? ''),
    status: (String(row.status || 'pending') as SupplierHubRequirementStatus),
    supplierResponseNote: String(row.supplier_response_note ?? ''),
    stockReservedAt: row.stock_reserved_at ? String(row.stock_reserved_at) : null,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? row.created_at ?? new Date().toISOString()),
    supplierBusinessName: row.supplier_business_name ? String(row.supplier_business_name) : undefined,
  };
}

async function getSignedInUser(): Promise<{ id: string; user: any } | null> {
  if (!supabase || !isSupabaseConfigured()) return null;
  const { data } = await supabase.auth.getUser();
  if (!data?.user?.id) return null;
  return { id: data.user.id, user: data.user };
}

async function resolveSupplierBusinessName(userId: string, user: any): Promise<string> {
  if (!supabase) return 'Verified Supplier';
  const [spRes, cpRes] = await Promise.all([
    supabase
      .from('supplier_profiles')
      .select('company_name')
      .eq('id', userId)
      .maybeSingle(),
    supabase
      .from('customer_profiles')
      .select('full_name')
      .eq('id', userId)
      .maybeSingle(),
  ]);
  const meta = user?.user_metadata ?? {};
  return String(
    spRes.data?.company_name ||
      meta.company_name ||
      meta.business_name ||
      cpRes.data?.full_name ||
      meta.full_name ||
      user?.email?.split('@')[0] ||
      'Verified Supplier'
  ).trim();
}

async function ensureSupplierGodownDirect(
  userId: string,
  payload: {
    godownId?: string;
    godownName: string;
    godownAddress: string;
    city: string;
    state: string;
    postalCode?: string;
  }
): Promise<{ ok: true; godown: SupplierGodownWithStats } | { ok: false; error: string }> {
  if (!supabase) return { ok: false, error: 'Supabase client is not configured.' };

  if (payload.godownId) {
    const { data: existingById } = await supabase
      .from('new_supplier_godowns')
      .select('*')
      .eq('id', payload.godownId)
      .eq('supplier_user_id', userId)
      .maybeSingle();
    if (existingById) {
      return { ok: true, godown: mapDbGodown(existingById) };
    }
  }

  const cleanName = payload.godownName.trim();
  const cleanAddress = payload.godownAddress.trim();
  const cleanCity = payload.city.trim();
  const cleanState = payload.state.trim();
  const cleanPostal = String(payload.postalCode ?? '').trim();

  // Check for existing godown matching unique index (supplier_user_id, lower(trim(godown_name)), lower(trim(city)))
  const { data: ownGodowns, error: listErr } = await supabase
    .from('new_supplier_godowns')
    .select('*')
    .eq('supplier_user_id', userId);

  if (listErr) {
    if (isMissingTableError(listErr)) {
      return {
        ok: false,
        error: 'Supplier Hub database tables are not provisioned yet. Run supabase/new_supplier_hub_migration.sql in Supabase SQL Editor.',
      };
    }
    return { ok: false, error: listErr.message || 'Unable to verify godown.' };
  }

  const matched = (ownGodowns ?? []).find(
    (g: any) =>
      String(g.godown_name ?? '').trim().toLowerCase() === cleanName.toLowerCase() &&
      String(g.city ?? '').trim().toLowerCase() === cleanCity.toLowerCase()
  );

  if (matched) {
    return { ok: true, godown: mapDbGodown(matched) };
  }

  const { data: created, error: insertErr } = await supabase
    .from('new_supplier_godowns')
    .insert({
      supplier_user_id: userId,
      godown_name: cleanName,
      address: cleanAddress,
      city: cleanCity,
      state: cleanState,
      postal_code: cleanPostal,
      is_active: true,
    })
    .select('*')
    .single();

  if (insertErr || !created) {
    return { ok: false, error: insertErr?.message || 'Unable to create godown record.' };
  }

  return { ok: true, godown: mapDbGodown(created) };
}

async function hubInvoke<T extends HubResponseBase>(
  action: string,
  payload: Record<string, any> = {}
): Promise<T> {
  const res = await invokeSupabaseEdgeFunction<T>('new-supplier-hub', {
    action,
    ...payload,
  });

  if (res.ok) {
    return {
      ...(res.data ?? {}),
      ok: Boolean((res.data as any)?.ok ?? true),
      statusCode: res.status ?? 200,
    } as T;
  }

  return {
    ...(res.data ?? {}),
    ok: false,
    statusCode: res.status ?? 500,
    error: res.error || 'Supplier Hub request failed.',
  } as T;
}

export const newSupplierHubService = {
  async pickAndUploadIngredientImage(): Promise<{
    image?: IngredientImageItem;
    cancelled?: boolean;
    error?: string;
  }> {
    const picked = await pickLocalFile('image/jpeg,image/png,image/webp,image/*');
    if (!picked) {
      return { cancelled: true };
    }
    const uploaded = await uploadFpoMarketplaceMedia({
      folder: 'product-photos',
      file: picked.blob,
      fileName: picked.name,
      mimeType: picked.mimeType,
    });
    if (uploaded.error || !uploaded.data) {
      return { error: uploaded.error || 'Image upload failed.' };
    }
    return {
      image: {
        path: uploaded.data.path,
        url: uploaded.data.url,
        name: uploaded.data.name,
      },
    };
  },

  async getSupplierDashboard(): Promise<
    HubResponseBase & {
      metrics?: SupplierHubDashboardMetrics;
      godowns?: SupplierGodownWithStats[];
      ingredients?: SupplierHubIngredient[];
      requirements?: ManufacturerHubRequirement[];
      stockLogs?: IngredientStockLog[];
    }
  > {
    return hubInvoke('supplier_dashboard');
  },

  async getGodowns(): Promise<
    HubResponseBase & {
      godowns?: SupplierGodownWithStats[];
    }
  > {
    return hubInvoke('list_godowns');
  },

  async createGodown(
    input: GodownInput
  ): Promise<HubResponseBase & { godown?: SupplierGodown }> {
    return hubInvoke('create_godown', input as unknown as Record<string, any>);
  },

  async updateGodown(
    godownId: string,
    input: GodownInput
  ): Promise<HubResponseBase & { godown?: SupplierGodown }> {
    return hubInvoke('update_godown', {
      godownId,
      ...(input as unknown as Record<string, any>),
    });
  },

  async createIngredient(
    input: IngredientListingInput
  ): Promise<HubResponseBase & { ingredient?: SupplierHubIngredient }> {
    return hubInvoke('create_ingredient', input as unknown as Record<string, any>);
  },

  async updateIngredient(
    ingredientId: string,
    input: IngredientListingInput
  ): Promise<HubResponseBase & { ingredient?: SupplierHubIngredient }> {
    return hubInvoke('update_ingredient', {
      ingredientId,
      ...(input as unknown as Record<string, any>),
    });
  },

  async adjustStock(
    ingredientId: string,
    payload: {
      availableQuantityKg?: number;
      stockStatus?: SupplierHubStockStatus;
      isActive?: boolean;
      note?: string;
    }
  ): Promise<HubResponseBase & { ingredient?: SupplierHubIngredient }> {
    return hubInvoke('adjust_stock', { ingredientId, ...payload });
  },

  async deleteIngredient(
    ingredientId: string
  ): Promise<HubResponseBase & { deletedId?: string }> {
    return hubInvoke('delete_ingredient', { ingredientId });
  },

  async getMarketplace(filters: IngredientFilterInput = {}): Promise<
    HubResponseBase & {
      listings?: SupplierHubIngredient[];
      facets?: { cities: string[]; states: string[]; categories: string[] };
    }
  > {
    return hubInvoke('marketplace', {
      search: filters.search,
      category: filters.category && filters.category !== 'All' ? filters.category : undefined,
      qualityGrade:
        filters.qualityGrade && filters.qualityGrade !== 'All' ? filters.qualityGrade : undefined,
      minAvailableKg: filters.minAvailableKg,
      city: filters.city,
      state: filters.state,
      maxPricePerKg: filters.maxPricePerKg,
      sortBy: filters.sortBy,
      includeSoldOut: filters.includeSoldOut,
    });
  },

  async getListingById(
    listingId: string
  ): Promise<HubResponseBase & { listing?: SupplierHubIngredient }> {
    return hubInvoke('get_listing', { listingId });
  },

  async getManufacturerRequirements(): Promise<
    HubResponseBase & {
      requirements?: SupplierHubRequirementWithSupplier[];
    }
  > {
    return hubInvoke('manufacturer_requirements');
  },

  async submitRequirement(
    input: ManufacturerRequirementInput & { selectedSupplierUserId?: string }
  ): Promise<HubResponseBase & { requirement?: ManufacturerHubRequirement }> {
    return hubInvoke('submit_requirement', input as unknown as Record<string, any>);
  },

  async respondToRequirement(
    requirementId: string,
    payload: {
      action: 'confirm' | 'reject' | 'fulfill' | 'cancel' | 'in_discussion';
      note?: string;
      acceptedQuantityKg?: number;
      proposedDeliveryDate?: string;
    }
  ): Promise<
    HubResponseBase & {
      requirement?: ManufacturerHubRequirement;
      ingredient?: SupplierHubIngredient;
      purchaseOrder?: any;
    }
  > {
    return hubInvoke('respond_requirement', {
      requirementId,
      decision: payload.action,
      note: payload.note,
      acceptedQuantityKg: payload.acceptedQuantityKg,
      proposedDeliveryDate: payload.proposedDeliveryDate,
    });
  },
};

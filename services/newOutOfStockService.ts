import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import { CartItem, CustomerProduct } from '@/types';
import {
  canManufacturerMarkAvailable,
  planBackInStockNotifications,
  validateCartAvailability,
} from './newOutOfStockRules';
import {
  getActiveSupabaseAccessToken,
  invokeSupabaseEdgeFunction,
  isEdgeFunctionUnavailable,
} from './newSupabaseEdgeClient';

export interface LiveStockProductSummary {
  id: string;
  name: string;
  subtitle: string;
  category: string;
  price: number;
  weightLabel: string;
  image: string;
  isAvailable: boolean;
  manualOutOfStock: boolean;
  availabilityReason: 'AVAILABLE' | 'MANUAL_OUT_OF_STOCK' | 'STOCK_ZERO';
  hasTrackedFinishedLots: boolean;
  saleableFinishedJars: number;
  subscriberCount: number;
  availabilityUpdatedAt?: string | null;
}

export interface CustomerStockSubscription {
  id: string;
  userId: string;
  productId: string;
  status: 'SUBSCRIBED' | 'NOTIFIED';
  createdAt?: string;
  updatedAt?: string;
  productName: string;
  productPrice: number;
  productWeight: string;
  productImage: string;
  productIsAvailable: boolean;
}

export const newOutOfStockService = {
  /** Live products with REAL saleable jars (QC-approved, unexpired) from the finished-stock ledger. */
  async fetchLiveProducts(): Promise<{ ok: boolean; products: LiveStockProductSummary[]; error?: string }> {
    if (!isSupabaseConfigured() || !supabase) return { ok: false, products: [], error: 'Backend not configured.' };
    const [prodRes, stockRes, subRes] = await Promise.all([
      supabase.from('customer_products').select('*').order('name', { ascending: true }),
      supabase.from('new_finished_batch_stock').select('product_id, jars_remaining, status, expiry_date').eq('status', 'ELIGIBLE'),
      supabase.from('new_customer_stock_notifications').select('product_id, status').eq('status', 'SUBSCRIBED'),
    ]);
    if (prodRes.error || !Array.isArray(prodRes.data)) {
      return { ok: false, products: [], error: prodRes.error?.message || 'Unable to load products.' };
    }
    const today = new Date().toISOString().slice(0, 10);
    const jarsByProduct = new Map<string, number>();
    for (const r of stockRes.data ?? []) {
      if (String(r.expiry_date) <= today) continue;
      jarsByProduct.set(r.product_id, (jarsByProduct.get(r.product_id) ?? 0) + Number(r.jars_remaining ?? 0));
    }
    const subsByProduct = new Map<string, number>();
    // Subscriptions are readable only for the caller's own rows; counts are best-effort for manufacturers.
    for (const r of subRes.data ?? []) subsByProduct.set(r.product_id, (subsByProduct.get(r.product_id) ?? 0) + 1);
    return {
      ok: true,
      products: prodRes.data.map((row: any) => {
        const jars = jarsByProduct.get(String(row.id)) ?? 0;
        const manual = Boolean(row.manual_out_of_stock);
        const available = row.is_available !== false && !manual;
        return {
          id: String(row.id),
          name: String(row.name || ''),
          subtitle: String(row.subtitle || ''),
          category: String(row.category || ''),
          price: Number(row.price || 0),
          weightLabel: String(row.weight_label || ''),
          image: String(row.image || ''),
          isAvailable: available,
          manualOutOfStock: manual,
          availabilityReason: manual ? 'MANUAL_OUT_OF_STOCK' : available ? 'AVAILABLE' : 'STOCK_ZERO',
          hasTrackedFinishedLots: true,
          saleableFinishedJars: jars,
          subscriberCount: subsByProduct.get(String(row.id)) ?? 0,
          availabilityUpdatedAt: row.availability_updated_at || null,
        } as LiveStockProductSummary;
      }),
    };
  },

  /**
   * Manual availability switch via the server RPC. Availability can never be forced on without QC-approved stock:
   * the server derives is_available from real inventory. No local-only "success" is ever returned.
   */
  async updateProductAvailability(input: {
    productId: string;
    productName: string;
    isAvailable: boolean;
    reason?: string;
    hasTrackedFinishedLots?: boolean;
    saleableFinishedJars?: number;
  }): Promise<{
    ok: boolean;
    message: string;
    notifiedCount: number;
    error?: string;
    persistedToSupabase: boolean;
  }> {
    const fail = (error: string) => ({ ok: false, message: error, error, notifiedCount: 0, persistedToSupabase: false });
    if (input.isAvailable) {
      const preCheck = canManufacturerMarkAvailable({
        productName: input.productName,
        hasTrackedFinishedLots: Boolean(input.hasTrackedFinishedLots),
        saleableFinishedJars: Number(input.saleableFinishedJars ?? 0),
      });
      if (!preCheck.allowed) return fail(preCheck.error || 'Cannot mark Available with zero finished stock.');
    }
    if (!isSupabaseConfigured() || !supabase) return fail('Backend not configured.');
    const { data, error } = await supabase.rpc('new_manufacturer_set_manual_availability', {
      p_product_id: input.productId,
      p_is_available: input.isAvailable,
    });
    if (error) return fail(error.message || 'The server refused the change.');
    const effective = Boolean((data as any)?.isAvailable);
    if (input.isAvailable && !effective) {
      return {
        ok: true,
        message: `${input.productName} is no longer manually blocked, but it stays unavailable until QC-approved stock exists.`,
        notifiedCount: 0,
        persistedToSupabase: true,
      };
    }
    return {
      ok: true,
      message: input.isAvailable
        ? `${input.productName} is available.`
        : `${input.productName} has been marked Out of Stock. Customers can no longer purchase it.`,
      notifiedCount: 0,
      persistedToSupabase: true,
    };
  },

  async fetchCustomerSubscriptions(): Promise<{ ok: boolean; subscriptions: CustomerStockSubscription[] }> {
    const token = await getActiveSupabaseAccessToken();

    if (isSupabaseConfigured() && token) {
      const edgeRes = await invokeSupabaseEdgeFunction<{
        ok: boolean;
        subscriptions?: CustomerStockSubscription[];
      }>('new-stock-availability', { action: 'customer_subscriptions' });
      if (edgeRes.ok && Array.isArray(edgeRes.data?.subscriptions)) {
        return { ok: true, subscriptions: edgeRes.data.subscriptions };
      }

      if (supabase && isEdgeFunctionUnavailable(edgeRes)) {
        const { data: userRes } = await supabase.auth.getUser();
        const userId = userRes.user?.id;
        if (!userId) return { ok: false, subscriptions: [] };

        const { data: subs, error } = await supabase
          .from('new_customer_stock_notifications')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: false });

        if (!error && Array.isArray(subs)) {
          const productIds = Array.from(
            new Set(subs.map((s: any) => String(s.product_id || '')).filter(Boolean))
          );
          const prodMap = new Map<string, any>();
          if (productIds.length > 0) {
            const { data: prodRows } = await supabase
              .from('customer_products')
              .select('id, name, price, weight_label, image, is_available, manual_out_of_stock')
              .in('id', productIds);
            for (const p of prodRows ?? []) {
              prodMap.set(String(p.id), p);
            }
          }

          return {
            ok: true,
            subscriptions: subs.map((row: any) => {
              const p = prodMap.get(String(row.product_id));
              return {
                id: String(row.id),
                userId: String(row.user_id),
                productId: String(row.product_id),
                status: row.status === 'NOTIFIED' ? 'NOTIFIED' : 'SUBSCRIBED',
                createdAt: row.created_at ? String(row.created_at) : undefined,
                updatedAt: row.updated_at ? String(row.updated_at) : undefined,
                productName: String(p?.name || row.product_id),
                productPrice: Number(p?.price || 0),
                productWeight: String(p?.weight_label || '250 g'),
                productImage: String(p?.image || ''),
                productIsAvailable: p ? p.is_available !== false && !p.manual_out_of_stock : false,
              };
            }),
          };
        }
      }
    }

    return { ok: false, subscriptions: [] };
  },

  async subscribeNotifyMe(
    product: Pick<CustomerProduct, 'id' | 'name'>
  ): Promise<{
    ok: boolean;
    requiresAuth?: boolean;
    alreadySubscribed?: boolean;
    message: string;
    subscriptionId?: string;
  }> {
    const token = await getActiveSupabaseAccessToken();

    if (isSupabaseConfigured() && !token) {
      return {
        ok: false,
        requiresAuth: true,
        message: 'Please sign in to your customer account to receive restock notifications.',
      };
    }

    if (isSupabaseConfigured() && token) {
      const edgeRes = await invokeSupabaseEdgeFunction<{
        ok: boolean;
        alreadySubscribed?: boolean;
        message?: string;
        subscription?: { id?: string };
      }>('new-stock-availability', {
        action: 'notify_me_subscribe',
        productId: product.id,
      });

      if (edgeRes.ok && edgeRes.data?.ok) {
        return {
          ok: true,
          alreadySubscribed: Boolean(edgeRes.data.alreadySubscribed),
          message:
            edgeRes.data.message || `We'll notify you when ${product.name} is available again.`,
          subscriptionId: edgeRes.data.subscription?.id,
        };
      }

      if (supabase && isEdgeFunctionUnavailable(edgeRes)) {
        const { data: userRes } = await supabase.auth.getUser();
        const userId = userRes.user?.id;
        if (!userId) {
          return {
            ok: false,
            requiresAuth: true,
            message: 'Please sign in to your customer account to receive restock notifications.',
          };
        }
        const subId = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const { error } = await supabase.from('new_customer_stock_notifications').upsert(
          {
            id: subId,
            user_id: userId,
            product_id: product.id,
            status: 'SUBSCRIBED',
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'user_id,product_id' }
        );
        if (error) {
          return { ok: false, message: error.message || 'Could not subscribe for restock alerts.' };
        }
        return {
          ok: true,
          message: `We'll notify you when ${product.name} is available again.`,
          subscriptionId: subId,
        };
      }

      return {
        ok: false,
        message: edgeRes.error || 'Unable to save notification subscription.',
      };
    }

    return {
      ok: true,
      message: `We'll notify you when ${product.name} is available again.`,
      subscriptionId: `local-sub-${product.id}`,
    };
  },

  async unsubscribeNotifyMe(productId: string): Promise<{ ok: boolean }> {
    const token = await getActiveSupabaseAccessToken();

    if (isSupabaseConfigured() && token) {
      const edgeRes = await invokeSupabaseEdgeFunction('new-stock-availability', {
        action: 'notify_me_unsubscribe',
        productId,
      });
      if (edgeRes.ok) return { ok: true };

      if (supabase && isEdgeFunctionUnavailable(edgeRes)) {
        const { data: userRes } = await supabase.auth.getUser();
        const userId = userRes.user?.id;
        if (userId) {
          const { error } = await supabase
            .from('new_customer_stock_notifications')
            .delete()
            .eq('user_id', userId)
            .eq('product_id', productId);
          return { ok: !error };
        }
      }
    }
    return { ok: true };
  },

  async validateCartLive(
    cart: CartItem[],
    fallbackProducts: CustomerProduct[],
    resolveComboProductIds?: (productId: string) => string[] | null
  ) {
    if (isSupabaseConfigured() && cart.length > 0) {
      const edgeRes = await invokeSupabaseEdgeFunction<{
        ok: boolean;
        products?: LiveStockProductSummary[];
      }>(
        'new-stock-availability',
        {
          action: 'validate_cart',
          items: cart.map((c) => ({
            productId: c.productId,
            name: c.name,
            sizeLabel: c.sizeLabel,
            quantity: c.quantity,
          })),
        },
        { requireAuth: false }
      );
      if (edgeRes.ok && Array.isArray(edgeRes.data?.products)) {
        const products = edgeRes.data.products;
        return {
          validation: validateCartAvailability(
            cart.map((c) => ({
              productId: c.productId,
              name: c.name,
              sizeLabel: c.sizeLabel,
              quantity: c.quantity,
            })),
            products.map((p: any) => ({
              id: p.id,
              name: p.name,
              isAvailable: p.isAvailable,
              manualOutOfStock: p.manualOutOfStock,
              activeBatchStockJars: p.hasTrackedFinishedLots ? p.saleableFinishedJars : undefined,
            })),
            resolveComboProductIds
          ),
          liveProducts: products,
        };
      }

      // Direct Supabase live catalog availability fallback when Edge Function is undeployed
      if (supabase && isEdgeFunctionUnavailable(edgeRes)) {
        const idsToFetch = new Set<string>();
        for (const item of cart) {
          idsToFetch.add(item.productId);
          const comboIds = resolveComboProductIds ? resolveComboProductIds(item.productId) : null;
          if (comboIds) comboIds.forEach((id) => idsToFetch.add(id));
        }
        const { data: liveRows, error } = await supabase
          .from('customer_products')
          .select('id, name, subtitle, category, price, weight_label, image, is_available, manual_out_of_stock')
          .in('id', Array.from(idsToFetch));
        if (!error && Array.isArray(liveRows) && liveRows.length > 0) {
          const liveProducts: LiveStockProductSummary[] = liveRows.map((row: any) => ({
            id: String(row.id),
            name: String(row.name || ''),
            subtitle: String(row.subtitle || ''),
            category: String(row.category || ''),
            price: Number(row.price || 0),
            weightLabel: String(row.weight_label || '250 g'),
            image: String(row.image || ''),
            isAvailable: row.is_available !== false && !row.manual_out_of_stock,
            manualOutOfStock: Boolean(row.manual_out_of_stock),
            availabilityReason:
              row.is_available === false || row.manual_out_of_stock
                ? 'MANUAL_OUT_OF_STOCK'
                : 'AVAILABLE',
            hasTrackedFinishedLots: false,
            saleableFinishedJars: 0,
            subscriberCount: 0,
          }));
          return {
            validation: validateCartAvailability(
              cart.map((c) => ({
                productId: c.productId,
                name: c.name,
                sizeLabel: c.sizeLabel,
                quantity: c.quantity,
              })),
              liveProducts.map((p) => ({
                id: p.id,
                name: p.name,
                isAvailable: p.isAvailable,
                manualOutOfStock: p.manualOutOfStock,
              })),
              resolveComboProductIds
            ),
            liveProducts,
          };
        }
      }
    }

    return {
      validation: validateCartAvailability(
        cart.map((c) => ({
          productId: c.productId,
          name: c.name,
          sizeLabel: c.sizeLabel,
          quantity: c.quantity,
        })),
        fallbackProducts.map((p) => ({
          id: p.id,
          name: p.name,
          isAvailable: p.isAvailable,
          manualOutOfStock: p.manualOutOfStock,
          sizeStockMap: p.sizeStockMap,
          activeBatchStockJars: p.activeBatchStockJars,
        })),
        resolveComboProductIds
      ),
      liveProducts: null,
    };
  },
};

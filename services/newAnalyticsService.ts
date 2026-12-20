// Role-scoped analytics. Every call is a database RPC that derives the caller from the session and enforces the role itself.
import { supabase } from '@/lib/supabase';

type Fn = 'new_manufacturer_sales_analytics' | 'new_supplier_analytics' | 'new_customer_analytics' | 'new_admin_analytics';

async function call(fn: Fn, from: string, to: string): Promise<any> {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data, error } = await supabase.rpc(fn, { p_from: from, p_to: to });
  if (error) throw new Error(error.message);
  return data;
}

export const newAnalytics = {
  manufacturer: (from: string, to: string) => call('new_manufacturer_sales_analytics', from, to),
  supplier: (from: string, to: string) => call('new_supplier_analytics', from, to),
  customer: (from: string, to: string) => call('new_customer_analytics', from, to),
  admin: (from: string, to: string) => call('new_admin_analytics', from, to),
};

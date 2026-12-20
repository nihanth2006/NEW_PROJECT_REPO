// PicklePro customer module · shared Edge Function helpers (Deno).
// Every function authenticates the caller INSIDE the function (never trusts body user ids).
// The service-role client is only used server-side after the caller has been authorised.
import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2';

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-razorpay-signature, x-razorpay-event-id',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

export function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

export function preflight(req: Request): Response | null {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  return null;
}

export function getAdminClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new HttpError(503, 'Server is not configured.');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Client that acts AS the caller (RLS + auth.uid() apply). */
export function getUserClient(req: Request): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL');
  const anon = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !anon) throw new HttpError(503, 'Server is not configured.');
  const authorization = req.headers.get('Authorization') ?? '';
  return createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: authorization ? { Authorization: authorization } : {} },
  });
}

export async function requireUser(req: Request): Promise<{ user: User; userClient: SupabaseClient }> {
  const authorization = req.headers.get('Authorization') ?? '';
  const token = authorization.replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new HttpError(401, 'Please sign in to continue.');
  const userClient = getUserClient(req);
  const { data, error } = await userClient.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, 'Your session has expired. Please sign in again.');
  return { user: data.user, userClient };
}

export async function optionalUser(req: Request): Promise<{ user: User | null; userClient: SupabaseClient }> {
  try {
    return await requireUser(req);
  } catch {
    return { user: null, userClient: getUserClient(req) };
  }
}

export async function readBody(req: Request): Promise<Record<string, any>> {
  if (req.method === 'GET') {
    const out: Record<string, any> = {};
    new URL(req.url).searchParams.forEach((v, k) => (out[k] = v));
    return out;
  }
  try {
    const parsed = await req.json();
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Maps Postgres / PostgREST errors raised by our RPCs to HTTP errors with the RPC's own message. */
export function rpcError(error: { code?: string; message?: string } | null): HttpError {
  const code = String(error?.code ?? '');
  const message = String(error?.message ?? 'Request failed.');
  const status =
    code === '28000' ? 401 :
    code === '42501' ? 403 :
    code === 'P0002' ? 404 :
    code === '23505' ? 409 :
    code === 'P0001' ? 409 :
    code === '22023' || code === '22P02' || code === '23514' ? 400 :
    500;
  return new HttpError(status, status === 500 ? 'Unexpected server error.' : message, { code });
}

export async function callRpc<T = any>(client: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw rpcError(error);
  return data as T;
}

export async function hasRole(admin: SupabaseClient, userId: string, roles: string[]): Promise<boolean> {
  const { data } = await admin
    .from('platform_user_roles')
    .select('role_id')
    .eq('user_id', userId)
    .is('revoked_at', null)
    .in('role_id', roles);
  return (data ?? []).length > 0;
}

export async function isApprovedManufacturer(admin: SupabaseClient, userId: string): Promise<boolean> {
  const { data } = await admin.from('manufacturer_profiles').select('status').eq('id', userId).maybeSingle();
  return String(data?.status ?? '') === 'APPROVED';
}

export function handleError(err: unknown): Response {
  if (err instanceof HttpError) {
    return json(err.status, { ok: false, error: err.message, ...(err.extra ?? {}) });
  }
  console.error('Unhandled edge error', err);
  return json(500, { ok: false, error: 'Unexpected server error.' });
}

/**
 * Loads the caller's order view from the new-customer-orders function, forwarding the caller's own JWT
 * (so ownership/role checks run there). Returns null when unavailable; callers treat the order as optional.
 */
export async function fetchOrderViewAsCaller(req: Request, orderId: string): Promise<any | null> {
  try {
    const url = Deno.env.get('SUPABASE_URL');
    const anon = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    if (!url) return null;
    const res = await fetch(`${url}/functions/v1/new-customer-orders`, {
      method: 'POST',
      headers: { Authorization: req.headers.get('Authorization') ?? '', apikey: anon, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'get_order', orderId }),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.order ?? null;
  } catch {
    return null;
  }
}

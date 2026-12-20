// PicklePro · new-admin-verification Edge Function
// Super Admin management of the Verification Admin team: list / invite / revoke.
// The service role key is read from the Edge runtime environment only and is
// never returned to, or required from, any client.
import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

function getAdminClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) {
    throw new HttpError(503, 'Server invitation service is not configured yet.');
  }
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function activeRoles(admin: SupabaseClient, userId: string): Promise<string[]> {
  const { data, error } = await admin
    .from('platform_user_roles')
    .select('role_id')
    .eq('user_id', userId)
    .is('revoked_at', null);
  if (error) throw new HttpError(500, 'Unable to verify administrator roles.');
  return (data ?? []).map((r: { role_id: string }) => r.role_id);
}

/** Verifies the caller's JWT with Supabase Auth and requires an active super_admin role. */
async function requireSuperAdmin(req: Request): Promise<{ admin: SupabaseClient; caller: User }> {
  const authHeader = req.headers.get('Authorization') ?? '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new HttpError(401, 'Sign in required.');

  const admin = getAdminClient();
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, 'Your session has expired. Sign in again.');

  const roles = await activeRoles(admin, data.user.id);
  if (!roles.includes('super_admin')) {
    await recordAdminActionAudit(admin, data.user, 'denied', null, '', { reason: 'not_super_admin' });
    throw new HttpError(403, 'Only a PicklePro Super Admin can manage verification administrators.');
  }
  return { admin, caller: data.user };
}

async function recordAdminActionAudit(
  admin: SupabaseClient,
  actor: User,
  action: 'invite_verification_admin' | 'grant_verification_admin' | 'revoke_verification_admin' | 'denied',
  targetUserId: string | null,
  targetEmail: string,
  detail: Record<string, unknown> = {}
): Promise<void> {
  const { error } = await admin.from('new_admin_action_audit_logs').insert({
    actor_user_id: actor.id,
    actor_email: actor.email ?? '',
    action,
    target_user_id: targetUserId,
    target_email: targetEmail,
    detail,
  });
  if (error) console.error('admin audit insert failed', error.message);
}

async function findUserByEmail(admin: SupabaseClient, email: string): Promise<User | null> {
  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new HttpError(500, 'Unable to look up the account.');
    const match = data.users.find((u) => (u.email ?? '').toLowerCase() === email);
    if (match) return match;
    if (data.users.length < 200) return null;
  }
  return null;
}

async function setRole(admin: SupabaseClient, userId: string, role: string, by: string, grant: boolean) {
  const now = new Date().toISOString();
  if (grant) {
    const { error } = await admin
      .from('platform_user_roles')
      .upsert(
        { user_id: userId, role_id: role, granted_by: by, granted_at: now, revoked_at: null, revoked_by: null },
        { onConflict: 'user_id,role_id' }
      );
    if (error) throw new HttpError(500, 'Unable to assign the role.');
  } else {
    const { error } = await admin
      .from('platform_user_roles')
      .update({ revoked_at: now, revoked_by: by })
      .eq('user_id', userId)
      .eq('role_id', role)
      .is('revoked_at', null);
    if (error) throw new HttpError(500, 'Unable to revoke the role.');
  }
}

async function listAdmins(admin: SupabaseClient) {
  const { data: rows, error } = await admin
    .from('platform_user_roles')
    .select('user_id, role_id, granted_at')
    .in('role_id', ['verification_admin', 'super_admin'])
    .is('revoked_at', null);
  if (error) throw new HttpError(500, 'Unable to load administrators.');

  const byUser = new Map<string, { roles: Set<string>; assignedAt: string }>();
  for (const row of rows ?? []) {
    const entry = byUser.get(row.user_id) ?? { roles: new Set<string>(), assignedAt: row.granted_at };
    entry.roles.add(row.role_id);
    if (row.granted_at < entry.assignedAt) entry.assignedAt = row.granted_at;
    byUser.set(row.user_id, entry);
  }

  const ids = [...byUser.keys()];
  const { data: profiles } = ids.length
    ? await admin.from('customer_profiles').select('id, full_name, email').in('id', ids)
    : { data: [] as { id: string; full_name: string; email: string }[] };
  const profileById = new Map((profiles ?? []).map((p) => [p.id, p]));

  const admins = [];
  for (const [userId, entry] of byUser) {
    const { data: authUser } = await admin.auth.admin.getUserById(userId);
    const user = authUser?.user;
    const profile = profileById.get(userId);
    const isSuperAdmin = entry.roles.has('super_admin');
    admins.push({
      userId,
      fullName: profile?.full_name || user?.user_metadata?.full_name || '',
      email: user?.email ?? profile?.email ?? '',
      roleId: isSuperAdmin ? 'super_admin' : 'verification_admin',
      isSuperAdmin,
      status: user?.last_sign_in_at ? 'Active' : 'Invitation Pending',
      assignedAt: entry.assignedAt,
      lastSignInAt: user?.last_sign_in_at ?? null,
    });
  }
  admins.sort((a, b) => Number(b.isSuperAdmin) - Number(a.isSuperAdmin) || a.email.localeCompare(b.email));
  return admins;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json(405, { ok: false, error: 'Method not allowed' });

  try {
    const { admin, caller } = await requireSuperAdmin(req);
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action ?? '');

    if (action === 'list') {
      return json(200, { ok: true, admins: await listAdmins(admin) });
    }

    if (action === 'invite') {
      const email = String(body?.email ?? '').trim().toLowerCase();
      const fullName = String(body?.fullName ?? '').trim();
      if (!EMAIL_PATTERN.test(email)) throw new HttpError(400, 'Enter a valid email address.');
      if (fullName.length < 2) throw new HttpError(400, 'Enter the administrator\u2019s full name.');

      let target = await findUserByEmail(admin, email);
      let mode = 'granted_existing_account';
      if (!target) {
        const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
          data: { full_name: fullName },
        });
        if (error || !data?.user) {
          throw new HttpError(502, `Invitation email could not be sent: ${error?.message ?? 'unknown error'}`);
        }
        target = data.user;
        mode = 'invited';
      }

      const targetRoles = await activeRoles(admin, target.id);
      if (targetRoles.some((r) => r === 'manufacturer' || r === 'supplier')) {
        throw new HttpError(409, 'Business accounts (manufacturer/supplier) cannot be made administrators. Use a separate staff account.');
      }

      await setRole(admin, target.id, 'verification_admin', caller.id, true);
      await setRole(admin, target.id, 'customer', caller.id, false);
      await admin.from('customer_profiles').update({ role: 'verification_admin' }).eq('id', target.id).neq('role', 'super_admin');
      await recordAdminActionAudit(
        admin,
        caller,
        mode === 'invited' ? 'invite_verification_admin' : 'grant_verification_admin',
        target.id,
        email,
        { fullName }
      );

      const admins = await listAdmins(admin);
      return json(200, {
        ok: true,
        mode,
        message: mode === 'invited'
          ? `Invitation sent to ${email}. They become active after accepting it.`
          : `${email} is now a Verification Admin.`,
        admin: admins.find((a) => a.userId === target!.id) ?? null,
      });
    }

    if (action === 'revoke') {
      const userId = String(body?.userId ?? '').trim();
      if (!userId) throw new HttpError(400, 'userId is required.');
      if (userId === caller.id) throw new HttpError(403, 'You cannot revoke your own Super Admin session.');

      const targetRoles = await activeRoles(admin, userId);
      if (targetRoles.includes('super_admin')) {
        throw new HttpError(403, 'Super Admin accounts cannot be revoked here.');
      }
      if (!targetRoles.includes('verification_admin')) {
        throw new HttpError(404, 'This account is not an active Verification Admin.');
      }

      await setRole(admin, userId, 'verification_admin', caller.id, false);
      await setRole(admin, userId, 'customer', caller.id, true);
      await admin.from('customer_profiles').update({ role: 'customer' }).eq('id', userId);
      const { data: targetUser } = await admin.auth.admin.getUserById(userId);
      await recordAdminActionAudit(admin, caller, 'revoke_verification_admin', userId, targetUser?.user?.email ?? '');
      return json(200, { ok: true });
    }

    throw new HttpError(400, 'Unknown action.');
  } catch (err) {
    if (err instanceof HttpError) return json(err.status, { ok: false, error: err.message });
    console.error('new-admin-verification failed', err);
    return json(500, { ok: false, error: 'Unexpected server error.' });
  }
});

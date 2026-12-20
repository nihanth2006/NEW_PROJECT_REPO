-- =============================================================================
-- PicklePro Phase 1 · 06 · Audit log for privileged admin-team actions
-- Written only by the new-admin-verification Edge Function (service role).
-- Readable by Super Admins only. Idempotent.
-- =============================================================================

create table if not exists public.new_admin_action_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users (id) on delete set null,
  actor_email text not null default '',
  action text not null check (action in ('invite_verification_admin', 'grant_verification_admin', 'revoke_verification_admin', 'denied')),
  target_user_id uuid references auth.users (id) on delete set null,
  target_email text not null default '',
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists new_admin_action_audit_logs_created_idx
  on public.new_admin_action_audit_logs (created_at desc);

alter table public.new_admin_action_audit_logs enable row level security;

drop policy if exists "new_admin_action_audit_read_super_admin" on public.new_admin_action_audit_logs;
create policy "new_admin_action_audit_read_super_admin" on public.new_admin_action_audit_logs
  for select to authenticated
  using (public.is_super_admin());

revoke all on public.new_admin_action_audit_logs from anon;
revoke insert, update, delete, truncate on public.new_admin_action_audit_logs from authenticated;
grant select on public.new_admin_action_audit_logs to authenticated;
grant select, insert on public.new_admin_action_audit_logs to service_role;

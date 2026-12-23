-- HXX per-admin approval credentials (Preview source only).
-- Do not apply to the production Supabase project from this migration file.
create table if not exists public.hxx_admin_approval_keys (
  id uuid primary key default gen_random_uuid(),
  admin_user_id uuid not null references auth.users(id) on delete cascade,
  key_hash text not null unique,
  label text not null default 'Admin approval key',
  scopes text[] not null default array['review:read','review:decide']::text[],
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by uuid references auth.users(id)
);
create index if not exists hxx_admin_approval_keys_admin_idx
  on public.hxx_admin_approval_keys(admin_user_id) where revoked_at is null;

create table if not exists public.hxx_admin_approval_audit (
  id bigint generated always as identity primary key,
  admin_user_id uuid not null references auth.users(id),
  key_id uuid references public.hxx_admin_approval_keys(id),
  catalog_id uuid not null,
  decision text not null check (decision in ('approved_metadata','rejected')),
  reason text,
  created_at timestamptz not null default now(),
  request_id text
);
create index if not exists hxx_admin_approval_audit_catalog_idx
  on public.hxx_admin_approval_audit(catalog_id, created_at desc);

alter table public.hxx_admin_approval_keys enable row level security;
alter table public.hxx_admin_approval_audit enable row level security;
revoke all on table public.hxx_admin_approval_keys from anon, authenticated;
revoke all on table public.hxx_admin_approval_audit from anon, authenticated;
grant all on table public.hxx_admin_approval_keys to service_role;
grant all on table public.hxx_admin_approval_audit to service_role;
grant usage, select on sequence public.hxx_admin_approval_audit_id_seq to service_role;

comment on table public.hxx_admin_approval_keys is
  'Per-admin HXX approval key digests. Raw keys are never stored.';
comment on table public.hxx_admin_approval_audit is
  'Append-only audit trail for HXX metadata approval decisions.';

-- Apply catalog decision and append its audit record in one database transaction.
create or replace function public.hxx_apply_admin_decision(
  p_catalog_id uuid,
  p_admin_user_id uuid,
  p_key_id uuid,
  p_decision text,
  p_reason text default ''
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  changed integer;
begin
  if p_decision not in ('approved_metadata', 'rejected') then
    raise exception 'Invalid decision';
  end if;

  update public.hxx_source_catalog
     set rights_status = p_decision,
         publication_status = 'hidden',
         playback_url = null,
         reviewed_at = now(),
         reviewed_by = p_admin_user_id
   where id = p_catalog_id
     and source_id in ('telegram-hub', 'external-sitemap-3lg7zcu3')
     and rights_status = 'pending_review';

  get diagnostics changed = row_count;
  if changed <> 1 then
    return false;
  end if;

  insert into public.hxx_admin_approval_audit
    (admin_user_id, key_id, catalog_id, decision, reason)
  values
    (p_admin_user_id, p_key_id, p_catalog_id, p_decision, nullif(p_reason, ''));

  return true;
end;
$$;
revoke all on function public.hxx_apply_admin_decision(uuid, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.hxx_apply_admin_decision(uuid, uuid, uuid, text, text) to service_role;

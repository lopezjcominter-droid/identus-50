-- 1) Errors seen by the app on users' devices (written only by the client-log Netlify function).
create table if not exists public.client_errors (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  project_id uuid,
  user_id uuid,
  user_email text,
  kind text,
  message text,
  stack text,
  url text,
  app_version text,
  online boolean,
  ua text,
  fingerprint text
);
create index if not exists client_errors_created_idx on public.client_errors (created_at desc);
create index if not exists client_errors_fp_idx on public.client_errors (fingerprint);
alter table public.client_errors enable row level security;  -- no policies: only the service role (Netlify functions) can read or write

-- 2) Storage used per bucket (read by the System health panel and the daily alert).
create or replace function public.storage_usage()
returns table(bucket_id text, objects bigint, bytes bigint, bytes_7d bigint)
language sql security definer set search_path = storage, public as $$
  select o.bucket_id::text,
         count(*)::bigint,
         coalesce(sum((o.metadata->>'size')::bigint), 0)::bigint,
         coalesce(sum(case when o.created_at > now() - interval '7 days' then (o.metadata->>'size')::bigint else 0 end), 0)::bigint
  from storage.objects o group by o.bucket_id
$$;
revoke all on function public.storage_usage() from public, anon, authenticated;
grant execute on function public.storage_usage() to service_role;

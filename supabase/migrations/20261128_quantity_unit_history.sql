-- Quantity Control: persist per-unit change history / RFI notes (previously kept only in the browser).
create table if not exists public.quantity_unit_history (
  id text primary key,
  project_id uuid not null,
  unit_id text not null,
  system text not null default 'Rough-In',
  at timestamptz not null default now(),
  actor text,
  action text,
  details text
);
create index if not exists quantity_unit_history_unit on public.quantity_unit_history (project_id, unit_id, at desc);
alter table public.quantity_unit_history enable row level security;
drop policy if exists quh_read on public.quantity_unit_history;
drop policy if exists quh_write on public.quantity_unit_history;
create policy quh_read on public.quantity_unit_history for select to authenticated using (has_project_access(project_id));
create policy quh_write on public.quantity_unit_history for insert to authenticated with check (has_project_access(project_id, array['admin','pm','inspector']));

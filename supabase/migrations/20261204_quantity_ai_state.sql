-- Quantity Control: AI count work in progress per model/system (markers, totals, drafts, verified flag), shared across devices.
create table if not exists public.quantity_ai_state (
  project_id uuid not null,
  unit_type text not null,
  system text not null,
  state jsonb not null default '{}'::jsonb,
  draft jsonb,
  verified boolean not null default false,
  updated_by text,
  updated_at timestamptz not null default now(),
  primary key (project_id, unit_type, system)
);
alter table public.quantity_ai_state enable row level security;
drop policy if exists qais_read on public.quantity_ai_state;
drop policy if exists qais_write on public.quantity_ai_state;
drop policy if exists qais_update on public.quantity_ai_state;
create policy qais_read on public.quantity_ai_state for select to authenticated using (has_project_access(project_id));
create policy qais_write on public.quantity_ai_state for insert to authenticated with check (has_project_access(project_id, array['admin','pm']));
create policy qais_update on public.quantity_ai_state for update to authenticated using (has_project_access(project_id, array['admin','pm'])) with check (has_project_access(project_id, array['admin','pm']));

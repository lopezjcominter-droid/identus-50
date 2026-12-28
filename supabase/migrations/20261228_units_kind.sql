-- Units can be apartments (default) or special rows such as corridors/hallways.
-- Special rows are kept out of the apartment totals by the app.
alter table public.units add column if not exists kind text not null default 'apartment';
alter table public.units drop constraint if exists units_kind_check;
alter table public.units add constraint units_kind_check check (kind in ('apartment', 'corridor', 'special'));
create index if not exists units_project_kind_idx on public.units (project_id, kind);

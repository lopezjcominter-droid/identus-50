-- Weekly Progress Report e-mail: one row per project. Only admins/PMs of the project read or change it.
-- Safe to run more than once.
create table if not exists public.progress_report_settings (
  project_id uuid primary key references public.projects(id) on delete cascade,
  enabled boolean not null default false,
  weekday smallint not null default 5,          -- 0=Sunday … 5=Friday
  send_time text not null default '18:00',
  timezone text not null default 'America/New_York',
  recipients text not null default '',
  subject text not null,
  body text not null,
  sender_name text, sender_title text,
  last_sent_at timestamptz,
  last_snapshot jsonb,                           -- progress of every unit/system at the last send (for "change this week")
  updated_by_name text,
  updated_at timestamptz not null default now()
);
alter table public.progress_report_settings enable row level security;
drop policy if exists pr_report_settings_rw on public.progress_report_settings;
create policy pr_report_settings_rw on public.progress_report_settings for all to authenticated
  using (current_profile_role() = 'admin' or has_project_access(project_id, array['admin','pm']))
  with check (current_profile_role() = 'admin' or has_project_access(project_id, array['admin','pm']));
select 'progress report settings ready' as result;

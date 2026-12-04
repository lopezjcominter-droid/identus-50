-- Project profile (first-time setup questions the AI count uses). Edited by admins only (existing projects UPDATE policy).
alter table public.projects add column if not exists profile jsonb not null default '{}'::jsonb;

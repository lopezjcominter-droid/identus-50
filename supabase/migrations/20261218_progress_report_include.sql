-- Which reports go in the weekly e-mail (progress, punch, inspections, quantity, final). Empty = all.
alter table public.progress_report_settings add column if not exists include jsonb;

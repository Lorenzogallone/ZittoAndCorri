-- One short sentence from the coach about the run (two lines at most), written
-- with the analysis: the home card shows it under the run just done instead of
-- the full comment cut short. Null for analyses made before this migration.
alter table public.evaluations
  add column if not exists headline text;

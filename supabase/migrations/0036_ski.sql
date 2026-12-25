-- Ski days: descents, lifts and stops measured from the streams (lib/metrics/ski.ts).
-- Only the totals; the single descents are recomputed when the page opens.
-- Null for the other sports and for recordings without altitude.
alter table public.activities
  add column if not exists ski jsonb;

-- CraftTrack sample references now support both legacy sequential references
-- (TGI-SMP-YYYY-0001) and non-sequential six-character references
-- (TGI-SMP-YYYY-RA5TX5). Dispatch references inherit the same sample code.
--
-- This is a compatibility expansion only: existing references remain valid.

ALTER TABLE public.crafttrack_sample_orders
  DROP CONSTRAINT IF EXISTS crafttrack_sample_orders_sampleNumber_format_check;

ALTER TABLE public.crafttrack_sample_orders
  ADD CONSTRAINT crafttrack_sample_orders_sampleNumber_format_check
  CHECK ("sampleNumber" ~ '^TGI-SMP-[0-9]{4}-(?:[0-9]{4,}|[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6})$');

ALTER TABLE public.crafttrack_sample_dispatches
  DROP CONSTRAINT IF EXISTS crafttrack_sample_dispatches_reference_check;

ALTER TABLE public.crafttrack_sample_dispatches
  ADD CONSTRAINT crafttrack_sample_dispatches_reference_check
  CHECK (reference ~ '^TGI-SMP-[0-9]{4}-(?:[0-9]{4,}|[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6})-D[0-9]{2,}$');

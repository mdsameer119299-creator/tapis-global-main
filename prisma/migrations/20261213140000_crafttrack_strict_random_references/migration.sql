-- Enforce the exact public reference formats after the authorised demo-data reset.
-- Production: TGI-ORD-YYYY-XXXXXX
-- Samples:    TGI-SMP-YYYY-XXXXXX
-- Dispatch:   TGI-SMP-YYYY-XXXXXX-D01 (D02, ...)

ALTER TABLE public."crafttrack_orders"
  ADD CONSTRAINT "crafttrack_orders_orderNumber_format_check"
  CHECK ("orderNumber" ~ '^TGI-ORD-[0-9]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$');

ALTER TABLE public."crafttrack_sample_orders"
  DROP CONSTRAINT IF EXISTS "crafttrack_sample_orders_sampleNumber_format_check";
ALTER TABLE public."crafttrack_sample_orders"
  ADD CONSTRAINT "crafttrack_sample_orders_sampleNumber_format_check"
  CHECK ("sampleNumber" ~ '^TGI-SMP-[0-9]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$');

ALTER TABLE public."crafttrack_sample_dispatches"
  DROP CONSTRAINT IF EXISTS "crafttrack_sample_dispatches_reference_check";
ALTER TABLE public."crafttrack_sample_dispatches"
  ADD CONSTRAINT "crafttrack_sample_dispatches_reference_check"
  CHECK ("reference" ~ '^TGI-SMP-[0-9]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}-D[0-9]{2,}$');

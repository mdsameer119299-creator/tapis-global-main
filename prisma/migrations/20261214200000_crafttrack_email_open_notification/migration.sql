-- Admin "Open detected" notification: additive columns only. No new table, no RLS or grant change
-- (the existing table-level protections on both tables apply to the new columns automatically).

-- Sample emails: openedAt becomes the FIRST detected open; the most recent open is kept separately.
ALTER TABLE "crafttrack_sample_notifications"
  ADD COLUMN "lastOpenedAt" TIMESTAMP(3),
  ADD COLUMN "adminOpenNotifiedAt" TIMESTAMP(3);

-- Rows opened before this migration: the stored openedAt was overwritten on every open, so it really is the
-- LAST open. Keep that value as lastOpenedAt, and mark them as already notified so that no retroactive
-- notices are sent for emails the admin could already see as opened.
UPDATE "crafttrack_sample_notifications"
   SET "lastOpenedAt" = "openedAt", "adminOpenNotifiedAt" = "openedAt"
 WHERE "openedAt" IS NOT NULL;

-- Production-order emails (open pixel only).
ALTER TABLE "crafttrack_notifications"
  ADD COLUMN "openedAt" TIMESTAMP(3),
  ADD COLUMN "lastOpenedAt" TIMESTAMP(3),
  ADD COLUMN "openCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "adminOpenNotifiedAt" TIMESTAMP(3);

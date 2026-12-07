CREATE TABLE "crafttrack_admin_password_reset_tokens" (
  "id" TEXT NOT NULL,
  "adminId" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_admin_password_reset_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "crafttrack_admin_password_reset_tokens_tokenHash_key"
  ON "crafttrack_admin_password_reset_tokens"("tokenHash");
CREATE INDEX "crafttrack_admin_password_reset_tokens_adminId_idx"
  ON "crafttrack_admin_password_reset_tokens"("adminId");
CREATE INDEX "crafttrack_admin_password_reset_tokens_expiresAt_idx"
  ON "crafttrack_admin_password_reset_tokens"("expiresAt");

ALTER TABLE "crafttrack_admin_password_reset_tokens"
  ADD CONSTRAINT "crafttrack_admin_password_reset_tokens_adminId_fkey"
  FOREIGN KEY ("adminId") REFERENCES "crafttrack_admin_users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

REVOKE ALL ON TABLE "crafttrack_admin_password_reset_tokens" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "crafttrack_admin_password_reset_tokens" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "crafttrack_admin_password_reset_tokens" FROM authenticated;
  END IF;
END $$;

ALTER TABLE "crafttrack_admin_password_reset_tokens" ENABLE ROW LEVEL SECURITY;

-- Loyalty OTP: one row per WhatsApp verification code sent for the Kewy
-- loyalty platform (POST /webhooks/loyalty/otp), so the send's own Zernio
-- webhooks are recognised and kept out of the inbox.
-- Hand-written, additive and idempotent, matching this repo's migration style.
-- Equal to `prisma migrate diff --from-schema-datamodel <c1fcbd8 schema>
-- --to-schema-datamodel prisma/schema.prisma --script` (Prisma 5.22.0, no DB),
-- plus IF NOT EXISTS and the duplicate_object wrapper around the foreign key.
--
-- Safe for the deployed main:
--   * One brand-new table. main neither reads nor writes it, so this is a
--     catalog-only change with no backfill and no lock on existing data.
--   * No UPDATE, DELETE, DROP or ALTER ... TYPE; no existing table is touched.
--   * The FK is on a new, empty table, so it validates instantly.

SET lock_timeout = '5s';

-- CreateTable
CREATE TABLE IF NOT EXISTS "OtpDispatch" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "templateName" TEXT NOT NULL,
    "providerMessageId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'sending',
    "failureCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OtpDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OtpDispatch_accountId_providerMessageId_idx" ON "OtpDispatch"("accountId", "providerMessageId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OtpDispatch_accountId_phoneHash_createdAt_idx" ON "OtpDispatch"("accountId", "phoneHash", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OtpDispatch_createdAt_idx" ON "OtpDispatch"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "OtpDispatch_workspaceId_requestId_key" ON "OtpDispatch"("workspaceId", "requestId");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "OtpDispatch" ADD CONSTRAINT "OtpDispatch_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

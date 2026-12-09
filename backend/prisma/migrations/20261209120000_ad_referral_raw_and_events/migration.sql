-- Ad referrals from Messenger and Instagram, and the raw referral object.
--   * `AdReferral.referralRaw`: the provider's attribution object as received,
--     so a field Meta sends that we do not model yet is not lost.
--   * `AdReferral.eventKey` (unique) and a nullable `messageId`: an ad click in
--     an existing Messenger/Instagram thread arrives as a referral with no
--     message, so that touch is keyed by the provider's event instead.
-- Hand-written, additive and idempotent, matching this repo's migration style.
-- Equal to `prisma migrate diff --from-schema-datamodel <3382975 schema>
-- --to-schema-datamodel prisma/schema.prisma --script` (Prisma 5.22.0, no DB),
-- plus IF NOT EXISTS.
--
-- Safe for the deployed main:
--   * Two nullable columns with no default and one dropped NOT NULL: catalog
--     only, no table rewrite, no backfill. Existing rows keep their messageId.
--   * main always writes `messageId` and never selects the new columns, so it
--     keeps working before and after this is applied.
--   * The unique index is built over a column that is NULL in every existing
--     row (NULLs are distinct), on a small table.
--   * No UPDATE, DELETE, DROP TABLE/COLUMN or ALTER ... TYPE.

SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "AdReferral" ADD COLUMN IF NOT EXISTS "eventKey" TEXT,
ADD COLUMN IF NOT EXISTS "referralRaw" JSONB,
ALTER COLUMN "messageId" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AdReferral_eventKey_key" ON "AdReferral"("eventKey");

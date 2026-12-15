-- Human Studio "Reshuffle" and what the niche agent learns from the
-- owner's approvals and rejects.
-- Additive only: nullable columns and one counter with a default. Safe to run twice.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "reshuffledAt" TIMESTAMP(3);
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "reshuffleFillUntil" TIMESTAMP(3);
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "clipTaste" TEXT;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "clipTasteAt" TIMESTAMP(3);
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "clipTasteDecisions" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "clipTasteSince" TIMESTAMP(3);
ALTER TABLE "DriveSourceClip" ADD COLUMN IF NOT EXISTS "shuffledAt" TIMESTAMP(3);

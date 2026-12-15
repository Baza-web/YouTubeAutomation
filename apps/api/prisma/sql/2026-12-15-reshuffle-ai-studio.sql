-- AI Studio "Reshuffle" (2026-12-15). Additive and safe to run twice.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "skippedTopics" TEXT;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "fillBusyUntil" TIMESTAMP(3);
ALTER TABLE "ContentItem" ADD COLUMN IF NOT EXISTS "renderClaimedAt" TIMESTAMP(3);

-- Trend scout (trend-scout.ts). Additive only.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "trendNotes" TEXT;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "trendsAt" TIMESTAMP(3);
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "trendsTriedAt" TIMESTAMP(3);
ALTER TABLE "DriveSourceClip" ADD COLUMN IF NOT EXISTS "trendAngle" TEXT;

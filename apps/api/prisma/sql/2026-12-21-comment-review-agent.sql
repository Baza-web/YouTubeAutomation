-- Comment review agent: a per-brand switch, and the review on each draft.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "autoEngage" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "reviewVerdict" TEXT;
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "reviewNote" TEXT;
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "postedBy" TEXT;

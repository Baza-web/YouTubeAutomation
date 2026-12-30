-- The marketing guide of a Human Studio brand (agents/marketing-guide.ts). Additive only.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "marketingGuide" TEXT;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "marketingGuideAt" TIMESTAMP(3);
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "marketingDraft" TEXT;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "marketingDraftAt" TIMESTAMP(3);

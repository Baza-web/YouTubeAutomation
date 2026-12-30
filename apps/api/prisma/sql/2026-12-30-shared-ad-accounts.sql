-- One ad account used by several brands, sorted by the code each campaign name starts with
-- (advertisements/shared-accounts.ts). Additive only.
ALTER TABLE "AdAccount" ADD COLUMN IF NOT EXISTS "campaignCodes" JSONB;
ALTER TABLE "AdRemoteCampaign" ADD COLUMN IF NOT EXISTS "unsorted" BOOLEAN NOT NULL DEFAULT false;

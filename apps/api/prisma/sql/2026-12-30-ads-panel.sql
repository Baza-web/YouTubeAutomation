-- The ads management panel (advertisements/panel.service.ts). Additive only.
ALTER TABLE "AdRemoteAd" ADD COLUMN IF NOT EXISTS "last7" JSONB;
ALTER TABLE "AdRemoteCampaign" ADD COLUMN IF NOT EXISTS "lastChange" JSONB;
ALTER TABLE "AdRemoteCampaign" ADD COLUMN IF NOT EXISTS "lastChangeAt" TIMESTAMP(3);
ALTER TABLE "AdAgentBrand" ADD COLUMN IF NOT EXISTS "targeting" JSONB;
CREATE TABLE IF NOT EXISTS "AdDecision" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "brandId" TEXT NOT NULL,
  "platform" TEXT,
  "kind" TEXT NOT NULL,
  "subjectKey" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "why" TEXT NOT NULL,
  "details" JSONB NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'SUGGESTED',
  "answer" TEXT,
  "answeredBy" TEXT,
  "answeredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AdDecision_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "AdDecision_accountId_status_idx" ON "AdDecision"("accountId", "status");
CREATE INDEX IF NOT EXISTS "AdDecision_brandId_kind_subjectKey_idx" ON "AdDecision"("brandId", "kind", "subjectKey");
ALTER TABLE "AdDecision" ENABLE ROW LEVEL SECURITY;

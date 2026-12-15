-- Creating approved campaigns on Meta, paused (additive, safe to re-run).

BEGIN;

CREATE TABLE IF NOT EXISTS "AdLaunch" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "configHash" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "step" TEXT NOT NULL DEFAULT 'CAMPAIGN',
    "remoteCampaignId" TEXT,
    "remoteAdSetId" TEXT,
    "remoteImageHash" TEXT,
    "remoteVideoId" TEXT,
    "remoteCreativeId" TEXT,
    "remoteAdId" TEXT,
    "note" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "startedBy" TEXT NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdLaunch_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AdLaunch_campaignId_key" ON "AdLaunch"("campaignId");
CREATE INDEX IF NOT EXISTS "AdLaunch_brandId_status_idx" ON "AdLaunch"("brandId", "status");

COMMIT;

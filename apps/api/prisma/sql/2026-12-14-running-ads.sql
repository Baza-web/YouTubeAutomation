-- Running ads: read-only mirror of what runs on Meta (additive, safe to re-run).

BEGIN;

CREATE TABLE IF NOT EXISTS "AdRemoteCampaign" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "adAccountId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "remoteId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "objective" TEXT,
    "status" TEXT,
    "effectiveStatus" TEXT,
    "dailyBudgetCents" INTEGER,
    "lifetimeBudgetCents" INTEGER,
    "budgetRemainingCents" INTEGER,
    "currency" TEXT NOT NULL,
    "startTime" TIMESTAMP(3),
    "stopTime" TIMESTAMP(3),
    "remoteCreatedAt" TIMESTAMP(3),
    "localCampaignId" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "goneAt" TIMESTAMP(3),

    CONSTRAINT "AdRemoteCampaign_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AdRemoteAd" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "adAccountId" TEXT NOT NULL,
    "remoteId" TEXT NOT NULL,
    "remoteCampaignId" TEXT,
    "adsetId" TEXT,
    "name" TEXT NOT NULL,
    "status" TEXT,
    "effectiveStatus" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "goneAt" TIMESTAMP(3),

    CONSTRAINT "AdRemoteAd_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AdRemoteDaily" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "adAccountId" TEXT NOT NULL,
    "remoteCampaignId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "impressions" INTEGER,
    "reach" INTEGER,
    "clicks" INTEGER,
    "spendCents" INTEGER,
    "frequency" DOUBLE PRECISION,
    "actions" JSONB NOT NULL DEFAULT '[]',
    "syncedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdRemoteDaily_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AdSyncRun" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "adAccountId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "note" TEXT,
    "campaigns" INTEGER NOT NULL DEFAULT 0,
    "ads" INTEGER NOT NULL DEFAULT 0,
    "days" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AdSyncRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AdRemoteCampaign_brandId_effectiveStatus_idx" ON "AdRemoteCampaign"("brandId", "effectiveStatus");

CREATE UNIQUE INDEX IF NOT EXISTS "AdRemoteCampaign_adAccountId_remoteId_key" ON "AdRemoteCampaign"("adAccountId", "remoteId");

CREATE INDEX IF NOT EXISTS "AdRemoteAd_brandId_remoteCampaignId_idx" ON "AdRemoteAd"("brandId", "remoteCampaignId");

CREATE UNIQUE INDEX IF NOT EXISTS "AdRemoteAd_adAccountId_remoteId_key" ON "AdRemoteAd"("adAccountId", "remoteId");

CREATE INDEX IF NOT EXISTS "AdRemoteDaily_brandId_day_idx" ON "AdRemoteDaily"("brandId", "day");

CREATE UNIQUE INDEX IF NOT EXISTS "AdRemoteDaily_adAccountId_remoteCampaignId_day_key" ON "AdRemoteDaily"("adAccountId", "remoteCampaignId", "day");

CREATE INDEX IF NOT EXISTS "AdSyncRun_adAccountId_startedAt_idx" ON "AdSyncRun"("adAccountId", "startedAt");

CREATE INDEX IF NOT EXISTS "AdSyncRun_brandId_startedAt_idx" ON "AdSyncRun"("brandId", "startedAt");

COMMIT;

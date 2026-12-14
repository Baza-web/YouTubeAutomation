BEGIN;
CREATE TABLE IF NOT EXISTS "AdAgentRun" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "trigger" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "model" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "webSearches" INTEGER NOT NULL DEFAULT 0,
    "webFetches" INTEGER NOT NULL DEFAULT 0,
    "costCents" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AdAgentRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AdInsight" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "sources" JSONB NOT NULL DEFAULT '[]',
    "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "decidedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdInsight_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AdAgentBrand" (
    "brandId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "focus" TEXT,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdAgentBrand_pkey" PRIMARY KEY ("brandId")
);

CREATE INDEX IF NOT EXISTS "AdAgentRun_brandId_agent_startedAt_idx" ON "AdAgentRun"("brandId", "agent", "startedAt");

CREATE INDEX IF NOT EXISTS "AdAgentRun_accountId_startedAt_idx" ON "AdAgentRun"("accountId", "startedAt");

CREATE INDEX IF NOT EXISTS "AdInsight_brandId_agent_status_idx" ON "AdInsight"("brandId", "agent", "status");

CREATE INDEX IF NOT EXISTS "AdInsight_accountId_status_idx" ON "AdInsight"("accountId", "status");

COMMIT;

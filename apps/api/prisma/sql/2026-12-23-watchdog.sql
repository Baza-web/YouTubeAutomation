-- Watchdog agent (2026-12-23): what it found, per business. Additive only: one new table.
CREATE TABLE IF NOT EXISTS "WatchdogIssue" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "brandId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "urgent" BOOLEAN NOT NULL DEFAULT false,
  "title" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "place" TEXT NOT NULL DEFAULT '',
  "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  "dismissedAt" TIMESTAMP(3),
  CONSTRAINT "WatchdogIssue_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WatchdogIssue_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "WatchdogIssue_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "WatchdogIssue_accountId_key_key" ON "WatchdogIssue"("accountId", "key");
CREATE INDEX IF NOT EXISTS "WatchdogIssue_accountId_resolvedAt_idx" ON "WatchdogIssue"("accountId", "resolvedAt");
CREATE INDEX IF NOT EXISTS "WatchdogIssue_brandId_idx" ON "WatchdogIssue"("brandId");
ALTER TABLE "WatchdogIssue" ENABLE ROW LEVEL SECURITY;

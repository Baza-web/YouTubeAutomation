-- Brand memory, manager agent's daily brief, earned freedom.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "memory" TEXT;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "memoryAt" TIMESTAMP(3);
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "memoryKey" TEXT;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "earnedFreedom" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "trustLevel" TEXT NOT NULL DEFAULT 'ASKS';
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "trustNote" TEXT;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "trustAt" TIMESTAMP(3);
CREATE TABLE IF NOT EXISTS "ManagerBrief" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "brief" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ManagerBrief_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ManagerBrief_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ManagerBrief_accountId_day_key" ON "ManagerBrief"("accountId", "day");

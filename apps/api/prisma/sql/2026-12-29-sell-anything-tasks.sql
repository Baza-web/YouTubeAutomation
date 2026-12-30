-- Tasks handed over by Sell Anything. The code went live on 27 Dec without this table.
CREATE TABLE IF NOT EXISTS "SellAnythingTask" (
  "id" TEXT NOT NULL,
  "externalTaskId" TEXT NOT NULL,
  "brandId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "instruction" TEXT NOT NULL,
  "risk" TEXT NOT NULL DEFAULT 'LOW',
  "status" TEXT NOT NULL DEFAULT 'RECEIVED',
  "payload" TEXT NOT NULL,
  "result" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SellAnythingTask_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SellAnythingTask_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "SellAnythingTask_externalTaskId_key" ON "SellAnythingTask"("externalTaskId");
CREATE INDEX IF NOT EXISTS "SellAnythingTask_brandId_status_createdAt_idx" ON "SellAnythingTask"("brandId", "status", "createdAt");
ALTER TABLE "SellAnythingTask" ENABLE ROW LEVEL SECURITY;

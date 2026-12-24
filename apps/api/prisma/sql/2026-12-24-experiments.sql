-- Automatic caption tests (experiments.ts). Additive only.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "experimentsOff" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS "ContentExperiment" (
  "id" TEXT NOT NULL,
  "brandId" TEXT NOT NULL,
  "openFor" TEXT,
  "kind" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lookedAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  "countA" INTEGER NOT NULL DEFAULT 0,
  "countB" INTEGER NOT NULL DEFAULT 0,
  "result" TEXT,
  "lift" INTEGER,
  CONSTRAINT "ContentExperiment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ContentExperiment_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ContentExperiment_openFor_key" ON "ContentExperiment"("openFor");
CREATE INDEX IF NOT EXISTS "ContentExperiment_brandId_startedAt_idx" ON "ContentExperiment"("brandId", "startedAt");
CREATE TABLE IF NOT EXISTS "ExperimentVideo" (
  "id" TEXT NOT NULL,
  "experimentId" TEXT NOT NULL,
  "brandId" TEXT NOT NULL,
  "contentItemId" TEXT NOT NULL,
  "arm" TEXT NOT NULL,
  "caption" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExperimentVideo_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ExperimentVideo_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "ContentExperiment"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ExperimentVideo_contentItemId_key" ON "ExperimentVideo"("contentItemId");
CREATE INDEX IF NOT EXISTS "ExperimentVideo_experimentId_idx" ON "ExperimentVideo"("experimentId");
ALTER TABLE "ContentExperiment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ExperimentVideo" ENABLE ROW LEVEL SECURITY;

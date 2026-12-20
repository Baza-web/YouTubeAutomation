-- Engagement agent (Human Studio): reply and outreach drafts, posted only on the owner's press.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "outreachSearchedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "EngagementTask" (
  "id" TEXT NOT NULL,
  "brandId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "targetUrl" TEXT,
  "targetAuthor" TEXT,
  "targetText" TEXT NOT NULL,
  "postId" TEXT,
  "postTitle" TEXT,
  "channelId" TEXT,
  "draft" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "postedId" TEXT,
  "error" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedAt" TIMESTAMP(3),
  CONSTRAINT "EngagementTask_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EngagementTask_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "EngagementTask_brandId_platform_kind_targetId_key" ON "EngagementTask"("brandId", "platform", "kind", "targetId");
CREATE INDEX IF NOT EXISTS "EngagementTask_brandId_status_createdAt_idx" ON "EngagementTask"("brandId", "status", "createdAt");

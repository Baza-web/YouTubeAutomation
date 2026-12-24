-- The owner's own wording, kept so the writers can learn from it. Additive only.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "ownerVoice" TEXT;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "ownerVoiceAt" TIMESTAMP(3);
CREATE TABLE IF NOT EXISTS "OwnerEdit" (
  "id" TEXT NOT NULL,
  "brandId" TEXT NOT NULL,
  "contentItemId" TEXT NOT NULL,
  "field" TEXT NOT NULL,
  "before" TEXT,
  "after" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OwnerEdit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OwnerEdit_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OwnerEdit_contentItemId_field_key" ON "OwnerEdit"("contentItemId", "field");
CREATE INDEX IF NOT EXISTS "OwnerEdit_brandId_updatedAt_idx" ON "OwnerEdit"("brandId", "updatedAt");
ALTER TABLE "OwnerEdit" ENABLE ROW LEVEL SECURITY;
-- Captions already written by hand before this table existed; their first version was not kept.
INSERT INTO "OwnerEdit" ("id", "brandId", "contentItemId", "field", "before", "after", "createdAt", "updatedAt")
SELECT 'oe' || md5(c."id" || 'CAPTION'), c."brandId", c."id", 'CAPTION', NULL, c."caption", max(a."createdAt"), max(a."createdAt")
FROM "ActivityLogEntry" a JOIN "ContentItem" c ON c."id" = a."contentItemId"
WHERE a."action" = 'Wrote the caption by hand' AND coalesce(c."caption", '') <> ''
GROUP BY c."id", c."brandId", c."caption"
ON CONFLICT ("contentItemId", "field") DO NOTHING;

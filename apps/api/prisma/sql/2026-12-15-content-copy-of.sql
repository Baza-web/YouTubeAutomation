-- One approval, several socials (Human Studio): each extra social gets its
-- own ContentItem that points back at the item that was reviewed.
-- Additive only: one nullable column and one index. Safe to run twice.
ALTER TABLE "ContentItem" ADD COLUMN IF NOT EXISTS "copyOfId" TEXT;
CREATE INDEX IF NOT EXISTS "ContentItem_copyOfId_idx" ON "ContentItem"("copyOfId");

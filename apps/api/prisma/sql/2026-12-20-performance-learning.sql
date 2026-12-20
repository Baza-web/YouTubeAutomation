-- The learning agent: what this brand's posted videos taught it (agents/performance-learning.ts).
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "performanceNotes" TEXT;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "performanceNotesAt" TIMESTAMP(3);
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "performanceNotesPosts" INTEGER NOT NULL DEFAULT 0;

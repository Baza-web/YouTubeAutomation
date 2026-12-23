-- Priority Drive folders for Human Studio brands (2026-12-23).
-- Additive only: two new columns, nothing else changes.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "priorityDriveFolders" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "DriveSourceClip" ADD COLUMN IF NOT EXISTS "isPriority" BOOLEAN NOT NULL DEFAULT false;

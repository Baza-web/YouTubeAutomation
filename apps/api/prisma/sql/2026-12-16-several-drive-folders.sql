-- A brand can use more than one Drive folder (2026-12-16).
-- Additive only: two new columns on Brand, nothing else changes.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "driveFolderName" TEXT;
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "extraDriveFolders" TEXT NOT NULL DEFAULT '[]';

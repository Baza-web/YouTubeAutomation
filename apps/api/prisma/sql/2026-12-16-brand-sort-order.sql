-- Dashboard order of brand cards, set by dragging (2026-12-16).
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "sortOrder" INTEGER;

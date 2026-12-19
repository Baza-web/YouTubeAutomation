-- The most videos the timing agent puts on one account in one day (audience clock). 0 = no limit.
ALTER TABLE "Brand" ADD COLUMN IF NOT EXISTS "maxPostsPerDay" INTEGER NOT NULL DEFAULT 0;

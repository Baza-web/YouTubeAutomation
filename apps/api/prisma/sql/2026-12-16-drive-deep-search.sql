-- Deep search for Human Studio (2026-12-16): look through every folder inside
-- the brand's main Drive folder, newest first, a few per folder.
-- Additive only: three empty columns, one index, one new table.
ALTER TABLE "DriveSourceClip" ADD COLUMN IF NOT EXISTS "folderId" TEXT;
ALTER TABLE "DriveSourceClip" ADD COLUMN IF NOT EXISTS "folderName" TEXT;
ALTER TABLE "DriveSourceClip" ADD COLUMN IF NOT EXISTS "driveCreatedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "DriveSourceClip_brandId_folderId_idx" ON "DriveSourceClip"("brandId", "folderId");

CREATE TABLE IF NOT EXISTS "DriveScanState" (
    "brandId" TEXT NOT NULL,
    "rootFolderId" TEXT NOT NULL,
    "folders" TEXT NOT NULL,
    "foldersFullAt" TIMESTAMP(3),
    "foldersRefreshedAt" TIMESTAMP(3),
    "newestSeen" TIMESTAMP(3),
    "oldestSeen" TIMESTAMP(3),
    "backlogDoneAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DriveScanState_pkey" PRIMARY KEY ("brandId")
);
DO $$ BEGIN
  ALTER TABLE "DriveScanState" ADD CONSTRAINT "DriveScanState_brandId_fkey"
    FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Same access rule as the other tables: nothing outside the app can read it.
ALTER TABLE "DriveScanState" ENABLE ROW LEVEL SECURITY;

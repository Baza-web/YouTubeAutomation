-- Human Studio photos: a Drive photo is offered for review like a video
-- (turned into a short moving clip when downloaded — render/photo-to-clip.ts).
ALTER TABLE "DriveSourceClip" ADD COLUMN IF NOT EXISTS "isPhoto" BOOLEAN NOT NULL DEFAULT false;
-- Existing search records start their sweep again once, so photos already passed are found.
ALTER TABLE "DriveScanState" ADD COLUMN IF NOT EXISTS "photosIncluded" BOOLEAN NOT NULL DEFAULT false;

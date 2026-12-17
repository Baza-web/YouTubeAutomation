-- Cover photo for a video: chosen in the clip editor (a moment from the video or an uploaded picture).
-- Sent as the Instagram Reel cover, and set as the Facebook / YouTube thumbnail right after posting.
ALTER TABLE "ContentItem" ADD COLUMN IF NOT EXISTS "coverPath" TEXT;

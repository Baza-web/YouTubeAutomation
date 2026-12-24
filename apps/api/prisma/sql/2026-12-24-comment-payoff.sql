-- What came back from each comment the app posted (agents/comment-payoff.ts).
-- Additive only.
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "payoffLikes" INTEGER;
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "payoffReplies" INTEGER;
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "payoffCreator" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "payoffReturned" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "payoffReplyAuthor" TEXT;
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "payoffReplyText" TEXT;
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "payoffMisses" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "EngagementTask" ADD COLUMN IF NOT EXISTS "payoffCheckedAt" TIMESTAMP(3);

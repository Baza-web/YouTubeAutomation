-- Watchdog (2026-12-23): what it saw on the account for a post that was never confirmed. Additive only.
ALTER TABLE "WatchdogIssue" ADD COLUMN IF NOT EXISTS "proof" TEXT;

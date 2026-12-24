-- Counts wrong passwords so guessing is stopped. Keys are hashes: no email or address is stored.
CREATE TABLE IF NOT EXISTS "SignInAttempt" (
  "key" TEXT NOT NULL,
  "count" INTEGER NOT NULL DEFAULT 1,
  "windowStart" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SignInAttempt_pkey" PRIMARY KEY ("key")
);
ALTER TABLE "SignInAttempt" ENABLE ROW LEVEL SECURITY;

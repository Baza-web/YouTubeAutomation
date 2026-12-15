-- Delete account: a note that an erasure happened (no names in it) and the
-- outside clean-up still to do. Safe to run more than once.
CREATE TABLE IF NOT EXISTS "AccountErasure" (
  "id" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "requestedBy" TEXT NOT NULL,
  "brandCount" INTEGER NOT NULL DEFAULT 0,
  "itemCount" INTEGER NOT NULL DEFAULT 0,
  "erasedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "AccountErasure_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ErasureTask" (
  "id" TEXT NOT NULL,
  "erasureId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ErasureTask_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ErasureTask_erasureId_idx" ON "ErasureTask"("erasureId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ErasureTask_erasureId_fkey') THEN
    ALTER TABLE "ErasureTask"
      ADD CONSTRAINT "ErasureTask_erasureId_fkey" FOREIGN KEY ("erasureId")
      REFERENCES "AccountErasure"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

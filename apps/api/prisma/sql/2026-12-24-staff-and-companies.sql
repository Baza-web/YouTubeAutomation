-- SaaS phase 0 (2026-12-24): people per business, and businesses that have no sign-in of their own yet.
ALTER TABLE "Account" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "Account" ALTER COLUMN "passwordHash" DROP NOT NULL;

CREATE TABLE IF NOT EXISTS "StaffMember" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "role" TEXT NOT NULL DEFAULT 'EDITOR',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "passwordHash" TEXT,
  "sessionVersion" INTEGER NOT NULL DEFAULT 1,
  "inviteTokenHash" TEXT,
  "inviteExpiresAt" TIMESTAMP(3),
  "lastSignInAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StaffMember_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StaffMember_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "StaffMember_email_key" ON "StaffMember"("email");
CREATE UNIQUE INDEX IF NOT EXISTS "StaffMember_inviteTokenHash_key" ON "StaffMember"("inviteTokenHash");
CREATE INDEX IF NOT EXISTS "StaffMember_accountId_idx" ON "StaffMember"("accountId");
ALTER TABLE "StaffMember" ENABLE ROW LEVEL SECURITY;

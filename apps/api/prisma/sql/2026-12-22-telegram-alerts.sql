-- Telegram post alerts: the chats a business connected (chatId null = waiting for Start to be pressed).
CREATE TABLE IF NOT EXISTS "TelegramChat" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "linkCode" TEXT,
  "chatId" TEXT,
  "title" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "linkedAt" TIMESTAMP(3),
  CONSTRAINT "TelegramChat_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TelegramChat_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "TelegramChat_linkCode_key" ON "TelegramChat"("linkCode");
CREATE UNIQUE INDEX IF NOT EXISTS "TelegramChat_accountId_chatId_key" ON "TelegramChat"("accountId", "chatId");
ALTER TABLE "TelegramChat" ENABLE ROW LEVEL SECURITY;

-- CreateTable
CREATE TABLE "AdSettings" (
    "accountId" TEXT NOT NULL,
    "allowSelfApproval" BOOLEAN NOT NULL DEFAULT false,
    "alertThresholds" JSONB NOT NULL DEFAULT '[50,75,90,100]',
    "leadAssignees" JSONB NOT NULL DEFAULT '[]',
    "leadAssignCursor" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdSettings_pkey" PRIMARY KEY ("accountId")
);

-- CreateTable
CREATE TABLE "AdAccount" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "brandId" TEXT,
    "platform" TEXT NOT NULL,
    "externalAccountId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "pageId" TEXT,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'CONFIGURED',
    "statusNote" TEXT,
    "lastVerifiedAt" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),
    "tokenExpiresAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "AdAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdContentSource" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'GOOGLE_DRIVE_FOLDER',
    "externalId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "lastSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "AdContentSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdAssetRef" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "sourceUrl" TEXT,
    "mediaType" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdAssetRef_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdPostResolution" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "platform" TEXT,
    "postRef" TEXT,
    "status" TEXT NOT NULL,
    "eligible" BOOLEAN NOT NULL DEFAULT false,
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "details" JSONB NOT NULL DEFAULT '{}',
    "promotionRef" JSONB,
    "checkedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdPostResolution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdCreative" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "assetRefId" TEXT,
    "postResolutionId" TEXT,
    "primaryText" TEXT NOT NULL DEFAULT '',
    "headline" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "callToAction" TEXT NOT NULL DEFAULT 'LEARN_MORE',
    "destinationUrl" TEXT,
    "utm" JSONB NOT NULL DEFAULT '{}',
    "placements" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdCreative_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdCampaign" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "adAccountId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "creativeId" TEXT,
    "audience" JSONB NOT NULL DEFAULT '{}',
    "placements" JSONB NOT NULL DEFAULT '[]',
    "tracking" JSONB NOT NULL DEFAULT '{}',
    "currency" TEXT NOT NULL,
    "dailyBudgetCents" INTEGER NOT NULL,
    "totalBudgetCents" INTEGER NOT NULL,
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "budgetPeriod" TEXT NOT NULL,
    "configVersion" INTEGER NOT NULL DEFAULT 1,
    "configHash" TEXT NOT NULL,
    "approvedVersion" INTEGER,
    "approvedHash" TEXT,
    "validationIssues" JSONB NOT NULL DEFAULT '[]',
    "remoteCampaignId" TEXT,
    "remoteRequestKey" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdByAi" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "AdCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdBudget" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "brandId" TEXT,
    "platform" TEXT,
    "period" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "plannedCents" INTEGER NOT NULL DEFAULT 0,
    "requestedCents" INTEGER NOT NULL DEFAULT 0,
    "approvedCents" INTEGER NOT NULL DEFAULT 0,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdBudget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdSpendRecord" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "adAccountId" TEXT NOT NULL,
    "campaignId" TEXT,
    "day" DATE NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdSpendRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdBillingRecord" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "adAccountId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "invoiceRef" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "taxCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdBillingRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdApprovalRequest" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "brandId" TEXT,
    "kind" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "configVersion" INTEGER NOT NULL DEFAULT 1,
    "configHash" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "requestedByAi" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decisionNote" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdApprovalRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdLead" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "campaignId" TEXT,
    "adAccountId" TEXT,
    "sourcePlatform" TEXT NOT NULL,
    "externalLeadId" TEXT,
    "name" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "country" TEXT,
    "utm" JSONB NOT NULL DEFAULT '{}',
    "stage" TEXT NOT NULL DEFAULT 'NEW',
    "assignedTo" TEXT,
    "saleValueCents" INTEGER,
    "currency" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "duplicateOfId" TEXT,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdLeadActivity" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdLeadActivity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdRecommendation" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "campaignId" TEXT,
    "platform" TEXT,
    "issue" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "action" TEXT NOT NULL,
    "objective" TEXT,
    "confidence" TEXT NOT NULL,
    "risks" TEXT,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdRecommendation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdAuditLog" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "brandId" TEXT,
    "actor" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AdAccount_brandId_idx" ON "AdAccount"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "AdAccount_accountId_platform_externalAccountId_key" ON "AdAccount"("accountId", "platform", "externalAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "AdContentSource_brandId_kind_externalId_key" ON "AdContentSource"("brandId", "kind", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "AdAssetRef_brandId_sourceType_sourceRef_key" ON "AdAssetRef"("brandId", "sourceType", "sourceRef");

-- CreateIndex
CREATE INDEX "AdPostResolution_brandId_createdAt_idx" ON "AdPostResolution"("brandId", "createdAt");

-- CreateIndex
CREATE INDEX "AdCreative_brandId_idx" ON "AdCreative"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "AdCampaign_remoteRequestKey_key" ON "AdCampaign"("remoteRequestKey");

-- CreateIndex
CREATE INDEX "AdCampaign_brandId_status_idx" ON "AdCampaign"("brandId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AdBudget_scopeKey_key" ON "AdBudget"("scopeKey");

-- CreateIndex
CREATE INDEX "AdBudget_accountId_period_idx" ON "AdBudget"("accountId", "period");

-- CreateIndex
CREATE UNIQUE INDEX "AdSpendRecord_sourceRef_key" ON "AdSpendRecord"("sourceRef");

-- CreateIndex
CREATE INDEX "AdSpendRecord_brandId_day_idx" ON "AdSpendRecord"("brandId", "day");

-- CreateIndex
CREATE INDEX "AdBillingRecord_brandId_period_idx" ON "AdBillingRecord"("brandId", "period");

-- CreateIndex
CREATE UNIQUE INDEX "AdBillingRecord_adAccountId_invoiceRef_key" ON "AdBillingRecord"("adAccountId", "invoiceRef");

-- CreateIndex
CREATE INDEX "AdApprovalRequest_accountId_status_idx" ON "AdApprovalRequest"("accountId", "status");

-- CreateIndex
CREATE INDEX "AdApprovalRequest_subjectId_idx" ON "AdApprovalRequest"("subjectId");

-- CreateIndex
CREATE INDEX "AdLead_brandId_stage_idx" ON "AdLead"("brandId", "stage");

-- CreateIndex
CREATE INDEX "AdLead_brandId_dedupeKey_idx" ON "AdLead"("brandId", "dedupeKey");

-- CreateIndex
CREATE INDEX "AdLeadActivity_leadId_idx" ON "AdLeadActivity"("leadId");

-- CreateIndex
CREATE INDEX "AdRecommendation_brandId_status_idx" ON "AdRecommendation"("brandId", "status");

-- CreateIndex
CREATE INDEX "AdAuditLog_accountId_createdAt_idx" ON "AdAuditLog"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "AdAuditLog_brandId_createdAt_idx" ON "AdAuditLog"("brandId", "createdAt");

-- AddForeignKey
ALTER TABLE "AdCreative" ADD CONSTRAINT "AdCreative_assetRefId_fkey" FOREIGN KEY ("assetRefId") REFERENCES "AdAssetRef"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdCreative" ADD CONSTRAINT "AdCreative_postResolutionId_fkey" FOREIGN KEY ("postResolutionId") REFERENCES "AdPostResolution"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdCampaign" ADD CONSTRAINT "AdCampaign_adAccountId_fkey" FOREIGN KEY ("adAccountId") REFERENCES "AdAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdCampaign" ADD CONSTRAINT "AdCampaign_creativeId_fkey" FOREIGN KEY ("creativeId") REFERENCES "AdCreative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdLeadActivity" ADD CONSTRAINT "AdLeadActivity_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "AdLead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


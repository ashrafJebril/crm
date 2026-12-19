-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "blockedAt" TIMESTAMP(3),
ADD COLUMN     "blockedById" TEXT,
ADD COLUMN     "firstAdReferralId" TEXT,
ADD COLUMN     "lastAdReferralId" TEXT,
ADD COLUMN     "lifecycleChangedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "closedAt" TIMESTAMP(3),
ADD COLUMN     "closedById" TEXT,
ADD COLUMN     "closedBySource" TEXT,
ADD COLUMN     "closingCategoryId" TEXT,
ADD COLUMN     "closingSummary" TEXT,
ADD COLUMN     "lastHumanReplyAt" TIMESTAMP(3),
ADD COLUMN     "lastIncomingAt" TIMESTAMP(3),
ADD COLUMN     "openedAt" TIMESTAMP(3),
ADD COLUMN     "openedSource" TEXT,
ADD COLUMN     "snoozedUntil" TIMESTAMP(3),
ADD COLUMN     "teamId" TEXT;

-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "attachments" JSONB,
ADD COLUMN     "isEcho" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "messagingTag" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "lastSeenAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Workflow" ADD COLUMN     "description" TEXT,
ADD COLUMN     "settings" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "WorkflowRun" ADD COLUMN     "contactId" TEXT,
ADD COLUMN     "conversationId" TEXT,
ADD COLUMN     "endReason" TEXT;

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "autoCloseMinutes" INTEGER,
ADD COLUMN     "closingNoteMode" TEXT NOT NULL DEFAULT 'off';

-- CreateTable
CREATE TABLE "LifecycleStage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "emoji" TEXT,
    "description" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "kind" TEXT NOT NULL DEFAULT 'active',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isWon" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LifecycleStage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContactLifecycleHistory" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "fromKey" TEXT,
    "toKey" TEXT,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT,
    "conversationId" TEXT,
    "adReferralId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContactLifecycleHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Team" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "assignmentMode" TEXT NOT NULL DEFAULT 'manual',
    "onlineOnly" BOOLEAN NOT NULL DEFAULT false,
    "maxOpen" INTEGER,
    "lastAssignedUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamMember" (
    "teamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamMember_pkey" PRIMARY KEY ("teamId","userId")
);

-- CreateTable
CREATE TABLE "ConversationCollaborator" (
    "conversationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConversationCollaborator_pkey" PRIMARY KEY ("conversationId","userId")
);

-- CreateTable
CREATE TABLE "ClosingCategory" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "outcome" TEXT NOT NULL DEFAULT 'neutral',
    "lostStageKey" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClosingCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "contactId" TEXT,
    "type" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConversationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookEventRaw" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "workspaceId" TEXT,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "WebhookEventRaw_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "conversationId" TEXT,
    "adReferralId" TEXT,
    "attributionModel" TEXT NOT NULL DEFAULT 'last_touch',
    "value" DECIMAL(12,3) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'JOD',
    "status" TEXT NOT NULL DEFAULT 'paid',
    "items" JSONB,
    "note" TEXT,
    "createdByType" TEXT NOT NULL DEFAULT 'user',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CapiSettings" (
    "workspaceId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "datasetId" TEXT,
    "accessTokenEnc" TEXT,
    "leadStageKey" TEXT,
    "purchaseOnOrder" BOOLEAN NOT NULL DEFAULT true,
    "defaultCurrency" TEXT NOT NULL DEFAULT 'JOD',
    "testEventCode" TEXT,
    "attributionWindowDays" INTEGER NOT NULL DEFAULT 7,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CapiSettings_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "CapiEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "eventName" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "orderId" TEXT,
    "contactId" TEXT,
    "conversationId" TEXT,
    "adReferralId" TEXT,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "responseCode" INTEGER,
    "responseBody" JSONB,
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CapiEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LifecycleStage_workspaceId_position_idx" ON "LifecycleStage"("workspaceId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "LifecycleStage_workspaceId_key_key" ON "LifecycleStage"("workspaceId", "key");

-- CreateIndex
CREATE INDEX "ContactLifecycleHistory_workspaceId_createdAt_idx" ON "ContactLifecycleHistory"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "ContactLifecycleHistory_workspaceId_toKey_createdAt_idx" ON "ContactLifecycleHistory"("workspaceId", "toKey", "createdAt");

-- CreateIndex
CREATE INDEX "ContactLifecycleHistory_contactId_createdAt_idx" ON "ContactLifecycleHistory"("contactId", "createdAt");

-- CreateIndex
CREATE INDEX "Team_workspaceId_idx" ON "Team"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Team_workspaceId_name_key" ON "Team"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "TeamMember_userId_idx" ON "TeamMember"("userId");

-- CreateIndex
CREATE INDEX "ConversationCollaborator_userId_idx" ON "ConversationCollaborator"("userId");

-- CreateIndex
CREATE INDEX "ClosingCategory_workspaceId_idx" ON "ClosingCategory"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ClosingCategory_workspaceId_name_key" ON "ClosingCategory"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "ConversationEvent_conversationId_createdAt_idx" ON "ConversationEvent"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "ConversationEvent_workspaceId_type_createdAt_idx" ON "ConversationEvent"("workspaceId", "type", "createdAt");

-- CreateIndex
CREATE INDEX "WebhookEventRaw_provider_receivedAt_idx" ON "WebhookEventRaw"("provider", "receivedAt");

-- CreateIndex
CREATE INDEX "WebhookEventRaw_workspaceId_receivedAt_idx" ON "WebhookEventRaw"("workspaceId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_publicId_key" ON "Order"("publicId");

-- CreateIndex
CREATE INDEX "Order_workspaceId_createdAt_idx" ON "Order"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "Order_workspaceId_adReferralId_idx" ON "Order"("workspaceId", "adReferralId");

-- CreateIndex
CREATE INDEX "Order_contactId_idx" ON "Order"("contactId");

-- CreateIndex
CREATE INDEX "CapiEvent_status_nextAttemptAt_idx" ON "CapiEvent"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "CapiEvent_workspaceId_createdAt_idx" ON "CapiEvent"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CapiEvent_workspaceId_eventName_eventId_key" ON "CapiEvent"("workspaceId", "eventName", "eventId");

-- CreateIndex
CREATE INDEX "Conversation_workspaceId_teamId_idx" ON "Conversation"("workspaceId", "teamId");

-- CreateIndex
CREATE INDEX "Conversation_snoozedUntil_idx" ON "Conversation"("snoozedUntil");

-- CreateIndex
CREATE INDEX "WorkflowRun_workflowId_contactId_status_idx" ON "WorkflowRun"("workflowId", "contactId", "status");

-- CreateIndex
CREATE INDEX "WorkflowRun_workspaceId_contactId_status_idx" ON "WorkflowRun"("workspaceId", "contactId", "status");

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_closingCategoryId_fkey" FOREIGN KEY ("closingCategoryId") REFERENCES "ClosingCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LifecycleStage" ADD CONSTRAINT "LifecycleStage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContactLifecycleHistory" ADD CONSTRAINT "ContactLifecycleHistory_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContactLifecycleHistory" ADD CONSTRAINT "ContactLifecycleHistory_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationCollaborator" ADD CONSTRAINT "ConversationCollaborator_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationCollaborator" ADD CONSTRAINT "ConversationCollaborator_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClosingCategory" ADD CONSTRAINT "ClosingCategory_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationEvent" ADD CONSTRAINT "ConversationEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationEvent" ADD CONSTRAINT "ConversationEvent_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CapiSettings" ADD CONSTRAINT "CapiSettings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CapiEvent" ADD CONSTRAINT "CapiEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Data: seed parity defaults for existing workspaces ──────────────────────

-- Lifecycle stages: the built-in set, plus any value contacts already use.
INSERT INTO "LifecycleStage" ("id","workspaceId","key","name","emoji","position","kind","isDefault","isWon","createdAt","updatedAt")
SELECT 'ls_' || md5(w."id" || s.key), w."id", s.key, s.name, s.emoji, s.pos, s.kind, s.is_default, s.is_won, now(), now()
FROM "Workspace" w
CROSS JOIN (VALUES
  ('lead','New Lead','🆕',0,'active',true,false),
  ('hot_lead','Hot Lead','🔥',1,'active',false,false),
  ('customer','Customer','🤩',2,'active',false,true),
  ('churned','Churned','🥶',3,'lost',false,false)
) AS s(key,name,emoji,pos,kind,is_default,is_won)
ON CONFLICT ("workspaceId","key") DO NOTHING;

INSERT INTO "LifecycleStage" ("id","workspaceId","key","name","position","kind","createdAt","updatedAt")
SELECT 'ls_' || md5(c."workspaceId" || lower(c."lifecycle")), c."workspaceId", lower(c."lifecycle"),
       initcap(replace(lower(c."lifecycle"),'_',' ')), 10,
       CASE WHEN lower(c."lifecycle") = 'blocked' THEN 'lost' ELSE 'active' END, now(), now()
FROM (SELECT DISTINCT "workspaceId", "lifecycle" FROM "Contact" WHERE coalesce(trim("lifecycle"),'') <> '') c
ON CONFLICT ("workspaceId","key") DO NOTHING;

-- Closing categories (respond.io defaults).
INSERT INTO "ClosingCategory" ("id","workspaceId","name","description","outcome","position","createdAt")
SELECT 'cc_' || md5(w."id" || c.name), w."id", c.name, c.descr, c.outcome, c.pos, now()
FROM "Workspace" w
CROSS JOIN (VALUES
  ('Sales Inquiry','The customer asked about buying, prices or products.','neutral',0),
  ('General Inquiry','The customer asked general questions (location, hours, policies) with no sign of buying.','neutral',1),
  ('Payment Issue','A problem with a payment or an invoice.','neutral',2),
  ('Others','Use only when no other category fits (spam, wrong person, unrelated).','neutral',3)
) AS c(name,descr,outcome,pos)
ON CONFLICT ("workspaceId","name") DO NOTHING;

-- Session anchors for existing conversations.
UPDATE "Conversation" SET "openedAt" = "createdAt" WHERE "openedAt" IS NULL;
UPDATE "Conversation" SET "closedAt" = coalesce("statusChangedAt", "updatedAt")
WHERE "status" IN ('closed','resolved','spam') AND "closedAt" IS NULL;

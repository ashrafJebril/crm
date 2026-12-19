# respond.io parity — Phase 0/1 build plan

Source of truth for scope: `docs/respond-io-gap-report.md` (gap report) and the respond.io
analysis at `C:\Users\ashra\Downloads\respond-io-analysis\respond-analysis\respond-io-analysis.md`.
Branch: `feat/respond-parity`. Five workstreams run **in parallel in the same working tree**.

## Already done (Phase 0 foundations — do not redo)
- Migration `backend/prisma/migrations/20261219150523_respond_parity_foundations` (applied to the local
  test DB). New models: `LifecycleStage`, `ContactLifecycleHistory`, `Team`, `TeamMember`,
  `ConversationCollaborator`, `ClosingCategory`, `ConversationEvent`, `WebhookEventRaw`, `Order`,
  `CapiSettings`, `CapiEvent`. New fields: Contact `blockedAt/blockedById/lifecycleChangedAt/
  firstAdReferralId/lastAdReferralId`; Conversation `snoozedUntil/openedAt/openedSource/closedAt/
  closedBySource/closedById/closingCategoryId/closingSummary/lastHumanReplyAt/lastIncomingAt/teamId`;
  Message `attachments (Json)/isEcho/messagingTag`; Workflow `settings/version/description`;
  WorkflowRun `contactId/conversationId/endReason`; Workspace `autoCloseMinutes/closingNoteMode`;
  User `lastSeenAt`. The migration seeds default lifecycle stages (lead, hot_lead, customer, churned +
  any value contacts use) and 4 closing categories for existing workspaces.
- `PrismaService` getters + tenancy scoping for the new models.
- `backend/src/conversation-events/` — `ConversationEventsService.record({...})` (global) +
  `GET /conversations/:id/events`. Use it for every timeline event. Realtime event `conversation.event`.
- `backend/src/parity/parity-triggers.ts` — new workflow trigger types + `emitTrigger(events, ws, type, payload)`.
- `backend/src/parity/parity-contracts.ts` — DI tokens + interfaces between workstreams.
- Global module skeletons registered in `app.module.ts`: `LifecycleStagesModule` (src/lifecycle-stages),
  `RoutingModule` (src/routing), `OrdersModule` (src/orders).
- Settings tab stubs wired into `src/screens/Settings.tsx`: `LifecycleStagesTab`, `TeamsTab`,
  `ConversationSettingsTab`, `SalesTrackingTab` (each owner replaces its stub file).
- Permission map: one block per workstream at the end of `ROUTE_PERMISSIONS`
  (`backend/src/permissions/permission-map.ts`). Every new route MUST be added there (a spec checks).

## Hard rules for every workstream
1. **Shared working tree.** Never run `git checkout/switch/stash/reset/restore/clean/commit/push`.
   Never revert or reformat files you don't own. Other agents are editing other files right now.
2. **Do not edit `backend/prisma/schema.prisma` or migrations.** If you truly need a schema change,
   finish everything else and list the exact change in your final report.
3. **Never touch the DB in `backend/.env`** (it is a cloud database). For DB-backed specs use
   `postgresql://aram:aram@localhost:5440/parity_test` via an env var, following the existing
   `*.db.spec.ts` pattern (skipped unless the env var is set).
4. Edit shared files only inside your marked block (permission map) or the exact places listed
   under your workstream. Read a file right before editing it (others may have changed it).
5. Provide your contract token from your global module (`{ provide: TOKEN, useExisting: Service }`);
   consume other workstreams' tokens with `@Optional() @Inject(TOKEN)` and degrade gracefully when absent.
6. Tests: every service/controller you add or change gets Jest specs in the repo's style (mocked
   Prisma, `*.spec.ts` next to the file). Run `npx jest <your paths>` from `backend/` and
   `npx tsc --noEmit -p tsconfig.json` (backend) / `npx tsc --noEmit -p tsconfig.app.json` (repo root,
   frontend) and `npx vitest run <your test files>` for frontend logic tests. Do not run the whole suite.
7. Frontend: bilingual via `tx(en, ar)` (`makeTx(t.lang)` / `useTweaks`), existing `useFetch`/`useMutation`
   hooks and `src/api/client.ts`, existing CSS classes. Build new inbox UI as **standalone components
   in `src/screens/inbox/parity/`** — do NOT edit `src/screens/Inbox.tsx` (an integration pass wires them).
8. Arabic-first product: labels must read naturally in Arabic.
9. Final report: what you built (files), what's tested (spec names + pass counts), anything you
   could not finish, required schema changes, and the exact props/API of each standalone component
   the integration pass must wire into `Inbox.tsx`.

## Workstreams and file ownership
- **A `parity:lifecycle-contacts`** — `backend/src/lifecycle-stages/**`, `backend/src/contacts/**`,
  `backend/src/tags/**`, `backend/src/custom-fields/**`, `backend/src/workspaces/workspace-defaults.ts`,
  `backend/src/mcp-server/**` (lifecycle/contact tools only); FE `src/screens/settings/LifecycleStagesTab.tsx`,
  `src/screens/contacts/**`, `src/screens/inbox/parity/Lifecycle*.tsx`, `src/screens/inbox/parity/Block*.tsx`.
- **B `parity:routing`** — `backend/src/routing/**`, `backend/src/conversations/**` (EXCEPT the
  messaging-window computation, owned by C), `backend/src/realtime/**`, `backend/src/team/**`,
  `backend/src/channels/inbound-sink.service.ts`, `backend/src/integrations/zernio.service.ts`
  (inbound/outbound hook calls only), `backend/src/integrations/agent-*.ts` + the AI reply gate
  (blocked check); FE `src/screens/settings/TeamsTab.tsx`, `ConversationSettingsTab.tsx`,
  `src/screens/inbox/parity/{Close*,Snooze*,Assign*,Collaborator*,Presence*,Takeover*}.tsx`, `src/api/presence*.ts`.
- **C `parity:meta`** — `backend/src/integrations/meta-webhooks.*`, `whatsapp.service.ts`,
  `facebook.service.ts`, `instagram.service.ts`, `backend/src/common/meta-*`, new
  `backend/src/webhook-raw/**`, the messaging-window function in `conversations.service.ts`;
  FE `src/screens/inbox/parity/Attachment*.tsx`, `src/screens/inbox/messageMedia.ts`.
- **D `parity:orders-capi`** — `backend/src/orders/**`, `backend/src/ad-attribution/**`,
  `backend/src/meta-ads/**`; FE `src/screens/settings/SalesTrackingTab.tsx`, `src/screens/ads/**`,
  `src/screens/inbox/parity/{RecordOrder*,Orders*}.tsx`.
- **E `parity:workflows`** — `backend/src/workflows/**`; FE `src/screens/workflows/**`.

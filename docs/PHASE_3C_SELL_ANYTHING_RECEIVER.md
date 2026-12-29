# Phase 3C — Human Studio receiver and durable intake

## Receiver implementation
In `Baza-web/YouTubeAutomation`:
- Added `POST /api/integrations/sell-anything/tasks`.
- Verifies HMAC-SHA256 over the exact raw body with a five-minute timestamp window and timing-safe comparison.
- Requires schema version 1.0, source Sell Anything, approved-task metadata, task title/instruction and a configured brand slug.
- Persists the inbound job in `SellAnythingTask`, scoped to the configured brand.
- Uses unique `externalTaskId` for idempotency; duplicate retries return the existing job ID.
- Does not publish anything or bypass the existing Human Studio approval/publishing controls.

## Sell Anything sender
- Phase 3B sender signs requests and sends idempotency key.
- Receiver endpoint contract is now explicit:
  `https://youtube.baza-boutique.com/api/integrations/sell-anything/tasks`
- Receiver response returns `jobId`, status and duplicate/accepted indication.

## Activation gates
- Set `SELL_ANYTHING_SHARED_SECRET` and `SELL_ANYTHING_BRAND_SLUG` in the Content Engine deployment.
- Set the same secret as `HUMAN_STUDIO_SHARED_SECRET` in Sell Anything.
- Configure `HUMAN_STUDIO_TASK_ENDPOINT` in Sell Anything.
- Apply and verify the Content Engine Prisma migration for `SellAnythingTask`.
- Apply and verify Sell Anything migration for `AiTask` and `HumanStudioHandoff`.
- Verify the receiver route is deployed and staging DB is connected.
- Only then run a signed round-trip test. Do not set production secrets in source control.

## Honest status
Receiver code and durable intake model are committed. A live round trip has not been tested: database migrations, deployment configuration and shared secrets are still required. The inbound task is durably queued, but the next stage must connect it to the Content Engine's existing creative workflow and send status callbacks. Human approval remains mandatory before publication.

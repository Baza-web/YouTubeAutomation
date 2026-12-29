# Phase 1N — Sell Anything receiver

## Receiver
POST /api/integrations/sell-anything/ingest

- HMAC-SHA256 verification over timestamp + raw request body.
- Constant-time signature comparison.
- Five-minute replay window.
- Zod validation and 20 KB body limit.
- Event and idempotency headers must match the signed payload.
- No media binary, seller phone number, private address, or account credentials are accepted.
- Listing consent and explicit publishingAuthorized=false are mandatory.
- Content is created in the dedicated sell-anything Human Studio brand as IDEA; it is never approved or published by the webhook.
- Duplicate keys are detected against existing campaign topics. The sender must retry with the same idempotency key.

## Environment
Configure SELL_ANYTHING_INGEST_SECRET (32+ random characters) in the Human Studio web deployment. It must match CONTENT_ENGINE_SHARED_SECRET in Sell Anything. The receiver returns 503 until configured.

## Brand
The receiver registers/uses Sell Anything.lk under Human Studio's house account, slug sell-anything, general audience, DRIVE_LIBRARY mode. It does not reuse Tiny Tunes Studio or Gem & Glow. Enabled platform is scoped from the signed payload.

## Activation checklist
1. Set matching secrets in both deployments using protected environment settings.
2. Deploy the receiver and confirm the route is live.
3. Send a consented test listing; verify a single IDEA is created under Sell Anything.lk.
4. Replay the same request; verify the same content item is returned and no duplicate is created.
5. Test altered signature, expired timestamp, mismatched idempotency header and missing consent; all must be rejected.
6. Human Studio team manually reviews the IDEA through its normal approval UI. No publish or schedule is triggered by ingestion.

## Limitations
- Receiver creates a text campaign draft only; it does not fetch listing media from Sell Anything.
- Drive transfer is not implemented by this endpoint. Brand-specific Drive folders must be selected by the Human Studio owner after the brand is visible.
- No database schema migration is required.
- No real production request is claimed until secrets are configured and the endpoint is deployed and exercised.

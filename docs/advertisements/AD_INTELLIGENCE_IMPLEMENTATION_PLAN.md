# Advertisements — implementation plan

## Phase 0 — done (off by flag)

Schema (15 tables), permissions, Meta mappings as data, Drive / Instagram / Facebook / library content picking (read-only),
post-link resolution with eligibility reasons, creatives, campaign drafts with checks, hash-bound approvals, budget
hierarchy, manual spend and invoices, reconciliation, leads, AI recommendation records, audit log, 14-section UI,
read-only JSON API, 15 acceptance tests.

## Turning Phase 0 on (needs the owner's go-ahead, in this order)

1. Apply `apps/api/prisma/sql/2026-12-14-advertisements.sql` to the live database.
2. Open **Ad accounts → Add the supplied Meta mappings**, then pick the right brand for Baza Boutique and Ceylon Gem Boutique
   (only Maison D'or matches a brand name by itself). Add Silver Boutique's account once the owner confirms which id is theirs.
3. Set `ADVERTISEMENTS_ENABLED=1` on Vercel and redeploy.
4. Optional for Phase 0, required for Phase 1: add `META_ADS_ACCESS_TOKEN` (a system-user token with `ads_read`;
   `ads_management` only when Phase 1 creation is approved).

## Phase 1 — Meta read sync and paused creation

- Verify ad accounts (status, currency, Page access) and show the result.
- Daily spend and insights import into `AdSpendRecord` (`sourceRef` = platform report id), metrics on the overview.
- Lead Ads webhook → `captureLead` (dedupe by Meta lead id).
- `createPausedCampaign` adapter: campaign + ad set + ad created **PAUSED**, once, after approval.

## Phase 2 — delivery control

Start / pause / resume after approval, pacing and threshold alerts (50 / 75 / 90 / 100 %), end-date handling.

## Phase 3 — more platforms

Google Ads, TikTok Ads, behind the same adapter interface.

## Phase 4 — staff logins

Per-person sign-in with the ten roles and per-brand scope; then switch self-approval off for good.

## Phase 5 — AI insights and reports

Evidence-backed recommendations from real metrics, monthly reports per brand.

## Phase 6 — automation rules

Rules that propose changes; every change still waits for a person.

## Run commands

```bash
# local test database (example)
export DATABASE_URL=postgresql://postgres@localhost:5433/baza_ads_test DIRECT_URL=$DATABASE_URL
npx prisma db push --schema apps/api/prisma/schema.prisma --skip-generate
npm run test:ads -w @baza/api                       # 15 acceptance tests
node --import tsx/esm --test apps/api/src/brand-scope.test.ts
ADVERTISEMENTS_ENABLED=1 npm run dev -w apps/web     # then open /advertisements signed in
```

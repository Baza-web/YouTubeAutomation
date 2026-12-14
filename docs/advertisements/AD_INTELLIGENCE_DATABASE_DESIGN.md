# Advertisements — database design

Prisma models live in `apps/api/prisma/schema.prisma` (search `model Ad`). The same change as plain SQL,
for review and for applying to the live database once authorized:
`apps/api/prisma/sql/2026-12-14-advertisements.sql` (only `CREATE TABLE` / `CREATE INDEX` /
`ADD CONSTRAINT`; it does not alter or drop any existing table).

Money is always whole cents (`Int`) plus a currency code. Nothing is converted between currencies.
Every table is scoped by `accountId` (tenant) and, where it belongs to one brand, `brandId`.

| Table | Purpose | Key rules in the schema |
|---|---|---|
| `AdSettings` | Per-account rules: self-approval switch, budget alert thresholds, lead assignees | One row per account (`accountId` is the key) |
| `AdAccount` | A platform ad account mapped to a brand (or unassigned), with Page, currency, verification status | Unique `(accountId, platform, externalAccountId)`; soft delete with `removedAt` |
| `AdContentSource` | A Drive folder a brand registered as an ad source | Unique `(brandId, kind, externalId)` |
| `AdAssetRef` | A reference to one picked file (Drive file, Instagram/Facebook media, library item). Stores a reference, never a copy | Unique `(brandId, sourceType, sourceRef)` |
| `AdPostResolution` | The result of checking a pasted post link: which platform, which post, whose, eligible or not and why | Insert-only history |
| `AdCreative` | Ad copy + CTA + destination + placements, built on exactly one asset **or** one existing post | Checked in the service: never both; an existing post can't carry new text |
| `AdCampaign` | Draft and its whole configuration, version and hash, approved version and hash, remote ids | `remoteRequestKey` unique so a retry can never create a second remote campaign |
| `AdBudget` | Monthly limit at one level: account-wide, brand, brand + platform | `scopeKey` unique per level and month; planned / requested / approved kept apart |
| `AdSpendRecord` | One day's spend for one ad account (manual now, platform import in Phase 1) | `sourceRef` unique, so the same report can't be counted twice; insert-only |
| `AdBillingRecord` | An invoice from the platform | Unique `(adAccountId, invoiceRef)`; insert-only |
| `AdApprovalRequest` | A request to approve a campaign launch, a budget increase or an AI recommendation, with a snapshot and the hash it was made for | Older pending requests for the same subject become `SUPERSEDED` |
| `AdLead` | A lead with stage, assignee, duplicate link | Indexed by `(brandId, dedupeKey)` |
| `AdLeadActivity` | Every change to a lead | Insert-only |
| `AdRecommendation` | An AI suggestion with its evidence (ids of real records of the same brand), confidence, risk | Waits for a person as an approval request |
| `AdAuditLog` | Who did what, when, before and after | Insert-only; no update or delete path in code |

## Statuses

- `AdAccount.status`: `CONFIGURED` → `VERIFIED` / `ERROR` / `DISABLED` (verification needs the Meta token).
- `AdCampaign.status`: `DRAFT` → `PENDING_APPROVAL` → `APPROVED` → (Phase 1) `PAUSED` / `SCHEDULED` / `ACTIVE` → `COMPLETED`; also `REJECTED`, `ARCHIVED`. Any material edit sends it back to `DRAFT`.
- `AdApprovalRequest.status`: `PENDING` → `APPROVED` / `REJECTED` / `SUPERSEDED`.
- `AdLead.stage`: `NEW`, `CONTACTED`, `QUALIFIED`, `WON`, `LOST`, `SPAM`.

## Applying it

Not applied to the live database. When authorized:

```bash
psql "$DIRECT_URL" -f apps/api/prisma/sql/2026-12-14-advertisements.sql
```

It is safe to run before the flag is turned on: no existing code reads these tables while the flag is off.

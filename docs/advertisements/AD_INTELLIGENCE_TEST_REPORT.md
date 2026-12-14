# Advertisements — test report (Phase 0, 2026-12-14)

Where: local Postgres 16 (`baza_ads_test`, port 5433) in the build container. The tests refuse any non-local
database and delete `META_ADS_ACCESS_TOKEN` before running, so nothing reaches Meta, Drive or a real account.
Drive and social reads use fakes that record every call, so the tests can prove no write was attempted.

## Acceptance tests — `npm run test:ads -w @baza/api` → **15 / 15 pass** (≈1.6 s)

| # | Test | Proves |
|---|---|---|
| setup | Supplied Meta mappings are matched by brand name only when unambiguous | No invented account ids; ambiguous names stay unassigned |
| 1 | Brand isolation is enforced on the server | A business can't read or change another brand's ad accounts, campaigns, leads or money, even by sending its id |
| 2 | Drive: only files inside the brand's registered folders, read-only | Files outside the folders are refused; no write call is ever made |
| 3 | Budgets: approvals, hierarchy limits, no self-approval, no currency mixing | Raising waits for approval; a level can't exceed its parent; currencies never mix |
| 4 | Approval integrity | Approval is tied to a hash; any change voids it; requester can't approve; launch is refused in Phase 0 and audited |
| 5 | Reconciliation keeps spend and invoices apart and shows every gap | Matched / mismatch / missing invoice / invoice without spend / no data; N/A instead of zero |
| 6 | AI recommendations must rest on real records of the same brand | Made-up or other-brand evidence is refused; a person must decide |
| 7 | Social content: only the brand's own connected accounts, read-only | |
| 8 | An existing post is promoted as it is, by reference | No new text on an existing post |
| 9 | Ineligible and unsupported posts are rejected with a reason | |
| 10 | One brand can't reach another brand's posts or media | |
| 11 | The original post is never changed | No write call recorded |
| 12 | AI and financial controls | AI can't approve, launch, raise budgets, record money or change settings |
| – | Leads: dedupe, round-robin assignment, masked contact details | Retries don't create duplicates |
| – | Overview counts only real records and leaves platform metrics as N/A | |

## Regression

| Check | Result |
|---|---|
| `src/brand-scope.test.ts` (existing brand isolation tests) | 2 / 2 pass |
| `tsc --noEmit` on `apps/web` | clean |
| `tsc` on `apps/api/src/advertisements` | clean (the package has older unrelated `rootDir` warnings for `@baza/shared`) |
| `next build` | passes |
| Production with the flag off | `/advertisements` returns 404; nav link hidden; existing pages unchanged |

## UI check (local, flag on, owner sign-in, 3 local test brands)

All 14 sections render at 1366 px and 390 px with no sideways page scroll and no browser errors. An unknown
section returns 404. Screenshots: `backups/screenshots/2026-12-14/ads-*.png`.

## Not tested (needs authorization or credentials)

- Meta account verification, spend import, lead webhook and paused campaign creation (Phase 1; needs `META_ADS_ACCESS_TOKEN`).
- The SQL migration on the live database (not applied).

# Advertisements — changelog

## 2026-12-14 — Phase 0

- Added 15 `Ad*` tables (Prisma + `apps/api/prisma/sql/2026-12-14-advertisements.sql`). Not yet applied to the live database.
- Added `@baza/api/advertisements`: access control, ad accounts, content (Drive, Instagram, Facebook, library), post links,
  creatives, campaigns, approvals, budgets, billing and reconciliation, leads, AI recommendations, overview, audit,
  read-only Meta adapter.
- Added `/advertisements` with 14 sections, server actions and a read-only JSON API, all behind `ADVERTISEMENTS_ENABLED`.
- Added an "Advertisements" nav link, shown only when the flag is on.
- Added 15 acceptance tests (`npm run test:ads -w @baza/api`).
- Launching a campaign is refused in Phase 0: nothing is sent to any platform and no money is spent.

## Same day, outside Advertisements

- Facebook Page picker: in-app steps for when Facebook shares only some Pages.
- Drive folder picker now opens in a pop-out window instead of a dropdown, lists every folder (not only the first 100),
  and "Stop using Drive" really clears the folder.

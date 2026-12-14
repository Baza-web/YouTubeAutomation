# Advertisements — changelog

## 2026-12-14 — Running ads (synced from Meta) and the Performance coach

- New **Running ads** section: every campaign and ad on each brand's Meta ad accounts, whether it was made in Meta Ads
  Manager or started here ("made here" / "from Ads Manager"), with status, budget, and the last 7 and 30 days of spend,
  results, cost per result, CTR, CPC and frequency. Arrows compare the last 7 days with the 7 before. Numbers Meta did
  not give show as N/A, never 0. People without budget rights see the campaigns but "Hidden" for money.
- Sync is read-only and goes through each brand's own Facebook login. The tools allowed for that login are now
  `METAADS_GET_AD_ACCOUNTS`, `METAADS_LIST_CAMPAIGNS`, `METAADS_LIST_ADS` and `METAADS_GET_INSIGHTS`: reading only. A login
  made before this gets the new list on its first sync. Nothing can pause, edit, create or spend through it.
- Auto sync: hourly cron `/api/cron/ad-sync` (minute 29), stalest accounts first, each at most about once an hour.
  "Sync now" per brand on the page. A failed sync keeps the earlier numbers and shows a plain reason (never the provider's
  raw error). Campaigns that disappear from Meta are marked "no longer on Meta", not deleted.
- The mirror is a reporting copy: it is refreshed in place and never written into the financial records (`AdSpendRecord`).
- New agent, **Performance coach** (5th): reads the synced numbers (last 7 days against the 7 before) and advises how to
  keep the ads performing. Advice must cite the facts it uses; it cannot pause, change budgets or launch. Runs every 2
  days (`AD_PERF_INTERVAL_DAYS`) and only for brands that have synced numbers. With no AI key it still saves its built-in
  checks: high frequency, falling click-through, spend with no results reported, rising cost per result, very low CTR,
  campaigns on but not delivering, and ads rejected or with issues on Meta. The campaign brainstormer now also builds on
  the coach's notes.
- New tables `AdRemoteCampaign`, `AdRemoteAd`, `AdRemoteDaily`, `AdSyncRun`
  (`apps/api/prisma/sql/2026-12-14-running-ads.sql`, additive). 16 new tests (`npm run test:ad-sync -w @baza/api`).

## 2026-12-14 — Facebook login for ads, per brand

- Each brand can connect its own Facebook login for its Meta ad accounts (Advertisements → Ad accounts, or the brand's
  Setup tab, row "Facebook ads"). Different brands can use different Facebook logins. The sign-in happens on Facebook's
  own page through the existing connection service (Composio toolkit `metaads`); the site never sees a password and
  stores no token. "Get a sign-in link to send" lets the ad account's owner sign in on their own device.
- The sign-in may only list ad accounts: the one tool allowed for it is `METAADS_GET_AD_ACCOUNTS`. Nothing that creates,
  edits, pauses or spends is allowed through it.
- After signing in, the brand picks its ad accounts from the list that login returns. The list is asked for again on the
  server when an account is picked, so an id typed into the form is refused. An account the business already has without
  a brand is given to the brand (no duplicate); an account that belongs to another brand is never taken.
- "Check access" on a Meta account uses its brand's own login when it has one, else the server-wide token.
- No database change. 11 new tests (`npm run test:meta-login -w @baza/api`).

## 2026-12-14 — AI agents

- Four advice-only agents per brand: ad account reviewer (reads the app's own records, no web), best-practices
  researcher (web search), competitor scout (web search and fetch of public pages only) and campaign brainstormer.
- New tables `AdAgentRun`, `AdInsight`, `AdAgentBrand` (`apps/api/prisma/sql/2026-12-14-ad-agents.sql`), applied to the
  live database the same day. Additive only.
- New "AI agents" section in Advertisements (replaces the "AI assistant, later" placeholder), an "Ad agents" link on each
  brand page, and "Start a draft from this" which pre-fills the new-campaign form. Budget fields are never pre-filled.
- Hourly cron `/api/cron/ad-agents` (minute 41) runs at most 2 agents per call, each brand about once a week
  (`AD_AGENT_INTERVAL_DAYS`, default 7), with a hard cap of `AD_AGENT_DAILY_RUNS` (default 16) runs per business per day.
  Model `AD_AGENT_MODEL` (default claude-opus-5-5, falls back to claude-sonnet-5-5). Each run's estimated cost is shown.
- Safety: agents run as an AI actor that cannot approve, launch, change budgets or spend. Web text is treated as data.
  A research note is kept only if every link it cites appeared in the search results; account advice must cite records
  that exist; campaign ideas are checked against Meta's objectives and placements, ages 18+ only. With no AI key, only the
  reviewer's built-in checks run. 10 new tests (`npm run test:ad-agents -w @baza/api`).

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

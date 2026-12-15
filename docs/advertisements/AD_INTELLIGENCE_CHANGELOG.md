# Advertisements — changelog

## 2026-12-15 — Create approved ads on Meta, paused

After someone other than the maker approves an ad, a person with the launch right presses **Create on Meta (paused)**
(Ad Studio step 6, or the campaign page). The app then makes, on that brand's own Meta ad account and through the
brand's own Facebook login: the campaign, the ad set, the photo or video, the creative and the ad. **Everything is
created PAUSED**; nothing runs or spends until a person turns it on in Meta Ads Manager (link shown).

- **Spend cap:** the ad set gets a *lifetime* budget equal to the approved total, so Meta can never spend more.
- **Allowlist:** every request passes `checkGraphRequest` (meta-graph.ts): create campaign/ad set/ad only with
  `status: PAUSED`; add image/video/creative; read back. No request can turn anything on, change, raise or delete.
- **No duplicates:** one `AdLaunch` row per campaign records each step as it finishes; every Meta name carries a
  `baza:<tag>`, so a step whose answer was lost is found again instead of made twice. One run at a time (3-minute lock).
- **Checked afterwards:** campaign, ad set and ad are read back; "done" only when all three are paused and the
  budget is exactly the approved total, otherwise "check in Ads Manager before turning anything on".
- **Videos:** Meta processes them first; the launch waits and shows **Continue**.
- **Locked once started:** the campaign and its creative cannot be edited or archived after the launch begins.
- **Not yet supported (refused with a plain reason, and warned about before approval):** Sales and Enquiries goals
  (need a pixel or lead form), message buttons, promoting an existing post, ads without a website link,
  currencies without cents. The Ad Studio now requires a website link and marks those goals.
- **Not tested against real Meta.** Only a fake Meta behind the same allowlist was used. No brand has signed in with
  Facebook for ads yet; the first real run should be watched together.
- Database: new empty table `AdLaunch` (prisma/sql/2026-12-15-ad-launch.sql, additive).
- Tests: 11/11 new launch tests; 15/15 ads, 8/8 studio, 10/10 agents, 11/11 Facebook login, 16/16 running ads.

## 2026-12-15 — Ad Studio: brand-first, step by step

- **Advertisements now opens on the Ad Studio**: one card per brand with a search box and filters (All / Needs you /
  Live / Not set up), so it keeps working as brands and ad accounts are added. Each card shows the brand's ad accounts,
  what is waiting and one "next step" button. A brand-limited person only sees their brands; another business's brands
  are never shown.
- **Each brand has its own studio page** (`/advertisements/studio?brand=…`), mirroring Human Studio: a strip of seven
  steps (Facebook → Ad account → Photo or video → Words → Budget → Approval → Live), each marked done or next, with the
  brand's other areas as tabs (Running ads, AI tips, Campaigns, Budget, Ad accounts, Leads, and More).
  1. **Sign in with Facebook** on Facebook's own page (or send a sign-in link to whoever owns the ad account). Coming
     back lands on step 2.
  2. **Choose the ad account** from the list that login returns ("Use this"); ids are never typed.
  3. **Pick a photo or video** from the brand's Drive folders, Instagram or Facebook posts, or the Content Engine.
     Nothing in Drive is moved, changed or deleted; videos are used as they are (trim in Human Studio first).
  4. **Write the words** — main text, headline, button, website link — with a live Feed / Story / Reel preview.
     "Suggest words with AI" offers three options to pick from; the AI is told never to invent prices, offers or facts,
     and nothing is saved until the person saves.
  5. **Set budget and dates**: a plain goal, daily spend, days, start day, countries and age. Below the minimum, past
     start days, no country or over 90 days are refused with a plain reason.
  6. **Send for approval**. If the budget has no room, the needed business, brand and platform budget requests are
     raised for approval at the same time and the ad is saved; once the budgets are approved it can be sent. The person
     who made an ad can never approve it.
  7. **Live**: what runs on Meta, synced read-only.
- Creating the ad on Meta (paused, for a last check) after approval is **not built yet**: nothing in the studio sends
  anything to Meta or spends money.
- No database change. 8 new tests (`npm run test:ad-studio -w @baza/api`); ads 15/15, agents 10/10, Facebook login
  11/11, running ads 16/16 still pass.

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

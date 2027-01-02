# Management Panel

`/management`, second in the main menu, for every signed-in person of every business. It shows what waits, then each
brand's videos, accounts, ads and agents, and links to the page where each thing is dealt with. It has no buttons or
forms. The Ads panel (`/advertisements/panel`) is unchanged and linked from here.

Code: `apps/api/src/management/control-room.service.ts` (facts), `apps/web/app/management/page.tsx` (page),
`apps/web/app/wall-hub.tsx` (the ring, shared with the Ads panel). Check: `npm run test:management` in `apps/api`,
on a local database.

## Rules

- It reads stored records only. It asks no platform anything, writes nothing and starts nothing.
- Every read is limited to the signed-in business and the brands in the scope. The ads part goes through the ads
  module's own actor and roles. A sign-in for another business is refused.
- No amounts of money. Budget requests are counted only for people with `budgets.view`. Ad agents' notes, costs and
  advice text are left out: only their number is shown.
- Unknown is N/A, never 0. Green needs a recent record that says so.
- One source that cannot be read makes only its own part N/A, with a "Partial data" badge. For example, without the ads
  records the content agents keep their state and only the ad agents say N/A.

## Where each fact comes from

| Shown | Source | Limits |
| --- | --- | --- |
| To approve, scheduled, late, failed | `ContentItem` | Late = more than an hour past its time |
| Posted, 7 days | `PublishLog` | One per platform post |
| Accounts | `SocialConnection`, `AccountConnection`, open `NOT_CONNECTED` watchdog issues | "Signed in" is the stored state with its date, not a test. The watchdog tests only platforms with posts booked in the next 7 days |
| Ads read | `AdAccount.lastSyncAt`, newest `AdSyncRun` | The last recorded read, not a complete one: the sync stops at a page limit and does not store whether it reached the end. So coverage is "unknown", zero is "None seen", and a brand with ad accounts is never green. Old after 3 hours. A failed read keeps the last good date |
| Campaigns running / not working | `runningAds` with stored data, `judgeCampaign` | Unsorted ads of a shared account are given to no brand |
| Content agents | newest `AgentRun` | It has no status field. A broken round is known by the sentence the agents write then. An agent that dies before writing shows as late |
| Manager agent, trend scout | newest `AgentRun` | They write only when something changed, so lateness is not known |
| Ad agents | newest `AdAgentRun`, new `AdInsight`, `AdAgentBrand.enabled` | Old after twice their interval; "had a problem" when still running after 10 minutes |

## Not there yet

- Staff limited to some brands: the service supports it and it is tested, but `StaffMember` has no brand list, so every
  sign-in sees all brands of its own business.
- Ad pagination and attribution, and shared decision and learning receipts, are the next batch.

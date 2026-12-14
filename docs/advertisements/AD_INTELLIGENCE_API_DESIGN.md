# Advertisements — API design

All entry points first call `requireAdActor()` (`apps/web/lib/ad-actor.ts`):

1. `ADVERTISEMENTS_ENABLED` off → **404** (the feature doesn't exist).
2. Not signed in → redirect to `/login` (pages) or **401** (JSON).
3. Signed in → an `AdActor { accountId, id, kind: 'USER', role, brandIds }`.
   Owner = `SUPER_ADMIN` over all brands of the house account; a business login = `ADVERTISING_ADMIN` over its own brands.

Then the service in `@baza/api/advertisements` checks the permission and the brand (`assertBrandAccess`) itself.
A brand id sent by the browser is only a request: if it isn't one of the actor's brands the answer is
"Not found, or not allowed" — the same as for a brand that doesn't exist, so ids can't be probed.

## Read-only JSON — `GET /api/advertisements/{resource}`

| Resource | Query | Returns |
|---|---|---|
| `overview` | `brandId?` | Per-brand counts, totals per currency, pending approvals, alerts. Platform metrics are `null`. |
| `accounts` | `brandId?` | Ad accounts the actor may see (no tokens; only `metaTokenConfigured: boolean`). |
| `campaigns` | `brandId?`, `status?` | Campaigns, with status and validation issues. |
| `approvals` | `brandId?`, `status?` | Approval requests with snapshots. |
| `budgets` | `period=YYYY-MM` | Budgets at each level. |
| `reconciliation` | `brandId`, `period` | Spend vs invoice per ad account: `MATCHED`, `MISMATCH`, `MISSING_INVOICE`, `INVOICE_WITHOUT_SPEND`, `NO_DATA`; missing numbers are `null`. |
| `leads` | `brandId?`, `stage?` | Leads; phone and email masked unless the actor has `customer.data`. |

Errors: `AdAccessError` → 404, `AdRuleError` → 400 with a plain message, anything else → 500 with a generic message (details only in server logs, never secrets).

`GET /api/advertisements/drive-thumb?brandId&fileId` — thumbnail of a Drive file **inside a folder the brand registered**. Checks the brand and folder first, fetches only from Google image hosts, no redirects, 10 s timeout, ≤ 2 MB, `Cache-Control: private`.

## Writes — server actions (`apps/web/app/advertisements/actions.ts`)

Every action goes through one wrapper: build the actor, call one service function, then redirect back to an
`/advertisements…` address with `?ok=` or `?err=` (the return address is checked so it can't send the user elsewhere).

| Area | Actions | Notes |
|---|---|---|
| Ad accounts | `seedMetaAccounts`, `addAdAccount`, `updateAdAccount`, `verifyAdAccount`, `toggleAdAccount`, `removeAdAccount` | Remove needs `confirm=yes`; verify needs the Meta token, otherwise says so |
| Content | `addDriveFolder`, `removeDriveFolder`, `pickAsset`, `resolvePostUrl` | Read-only toward Drive and social accounts; removing a folder only forgets it here |
| Creatives | `createCreative`, `updateCreative` | One asset or one existing post; editing a creative used by a live campaign is refused |
| Campaigns | `createCampaign`, `updateCampaign`, `submitCampaign`, `launchCampaign`, `archiveCampaign` | Launch is refused in Phase 0 and the refusal is audited |
| Budgets | `setBudget` | Lowering applies at once; raising becomes an approval request |
| Approvals | `decideApproval` | Approve or reject (reject needs a reason); never the requester unless self-approval is turned on |
| Leads | `captureLead`, `leadStage`, `assignLead`, `leadNote` | Retries with the same external id return the same lead |
| Money | `recordSpend`, `recordInvoice` | Insert-only; duplicates refused |
| Settings | `updateAdSettings` | People only, `settings.manage` |

## Service functions (for Phase 1 jobs and tests)

`@baza/api/advertisements` exports the same operations with an explicit actor, e.g.
`createCampaign(actor, input)`, `decideApproval(actor, id, 'APPROVED', note)`, `recordSpend(actor, input)`.
Background jobs (Phase 1 sync, webhooks) will use `kind: 'SYSTEM'` actors, which can record platform data but
can never approve, launch or raise a budget.

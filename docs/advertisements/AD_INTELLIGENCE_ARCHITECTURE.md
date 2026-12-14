# Advertisements — architecture (Phase 0)

Status: built and tested locally, **switched off in production**. Every page and API under
`/advertisements` returns 404 and the nav link stays hidden until the server variable
`ADVERTISEMENTS_ENABLED` is set to `1`. The live database has not been changed yet.

## 1. Repository audit (what the module plugs into)

| Existing piece | Where | How Advertisements uses it |
|---|---|---|
| Accounts (tenants) and brands | `apps/api/prisma/schema.prisma` (`Account`, `Brand`), `brand.service.ts` | Every ad record carries `accountId` + `brandId`. Brands are loaded from the database, never hard-coded. |
| Sign-in | `apps/web/lib/admin-session.ts`, `tenant-session.ts`, `account-context.ts` | The owner (admin cookie) and each business (tenant cookie) become an `AdActor`. There are no per-staff logins yet. |
| Brand ownership check | `resolveRequestAccountId()`, `assertOwnsBrand` | Re-done inside every ads service call via `assertBrandAccess` (server-side, never trusts a brand id sent by the page). |
| Google Drive (Composio) | `drive-source.ts`, `/api/drive-folders` | Read-only listing of folders a brand registered as ad sources. Nothing is moved, renamed, trashed or uploaded. |
| Instagram / Facebook / YouTube connections (Composio) | `social-connection.service.ts` | Read-only: list a brand's own recent posts and resolve a pasted post link. |
| Content approval (`ApprovalService`) | `apps/api/src/approval` | Untouched. Ads have their own approval table (`AdApprovalRequest`) with stricter rules. |
| Vercel / Next.js App Router | `apps/web/app` | New pages under `app/advertisements`, server actions in `actions.ts`, read-only JSON in `app/api/advertisements`. |

Nothing existing was removed. The only edits to existing files: the nav link (shown only when the flag is on) in `app/page.tsx` and `app/photo-editor/page.tsx`, and new styles appended to `globals.css`.

## 2. Layers

```
Browser ──► app/advertisements/[[...section]]/page.tsx  (server components, read)
        └─► app/advertisements/actions.ts               (server actions, write)
        └─► app/api/advertisements/[resource]           (read-only JSON)
                     │  requireAdActor(): flag on? signed in? → AdActor
                     ▼
        @baza/api/advertisements  (all rules live here, not in the page)
          access.ts         roles, permissions, brand scoping, AI limits
          accounts.service  ad-account ⇄ brand mapping, verification
          content.service   Drive / Instagram / Facebook / library, read-only
          post-url.service  pasted post link → own-brand post, eligibility
          creatives.service ad copy + one asset or one existing post
          campaigns.service draft → checks → approval → launch (refused in Phase 0)
          approvals.service hash-bound approval requests
          budgets.service   account → brand → platform → campaign limits
          billing.service   spend records, invoices, reconciliation
          leads.service     capture, dedupe, assignment, masking
          recommendations   AI suggestions backed by real records
          overview.service  counts only real records; metrics N/A
          audit.ts          append-only audit log
          meta-ads.adapter  Graph API reads (needs META_ADS_ACCESS_TOKEN)
                     ▼
        Prisma → Postgres (15 Ad* tables)
```

## 3. Core rules and where they are enforced

| Rule | Enforced in |
|---|---|
| A brand only sees its own accounts, content, campaigns, leads, money | `assertBrandAccess` / `visibleBrands` in `access.ts`, called first by every service function |
| AI cannot approve, launch, raise budgets or move money | `AI_PERMISSIONS` in `access.ts`; approval and launch also require `actor.kind === 'USER'` |
| Creator cannot approve their own campaign or budget | `decideApproval` (unless the owner turns on `AdSettings.allowSelfApproval`) |
| Any material change voids an approval | `campaignHashOf` covers every material field and the creative; `updateCampaign`/`updateCreative` re-hash, drop approval, supersede pending requests |
| New remote campaigns are created paused, exactly once | `launchCampaign` sets `remoteRequestKey` before any call and creates `PAUSED`; Phase 0 has no create adapter, so launch is refused and audited |
| Never overwrite financial history | Spend has a unique `sourceRef`; invoices are unique per account + reference; both are insert-only |
| No invented numbers | Platform metrics are `null` and shown as N/A; totals are per currency, never converted |
| Original posts are never changed | Promotion stores a reference (`AdPostResolution`); no write calls exist for posts |
| Drive is never changed | Only list/read calls; thumbnails are proxied with an authorization check |

## 4. Meta mappings

Supplied mappings are stored as data (seed button on the Ad accounts page), never in code:

| Business | Ad account | Page | Currency |
|---|---|---|---|
| Baza Boutique (primary) | 634596352612085 | 119251994606361 | USD |
| Ceylon Gem Boutique | 1159333219066886 | 253273208016510 | USD |
| Maison D'or | 681976447720149 | 108193617800267 | USD |

A mapping is attached to a brand automatically only when exactly one brand name matches; otherwise it
waits unassigned for the owner to pick. On the live data only Maison D'or matches a brand by name.

Silver Boutique has no supplied mapping, so none is created. For reference only (seen with read access,
not stored): ad accounts 171574068051979 (status UNSETTLED) and 24634636432900589 (read-only), Page
326155008203669. The owner must confirm which one belongs to which brand.

## 5. Phases

| Phase | Scope | State |
|---|---|---|
| 0 | Data model, permissions, mapping, content picking, creatives, drafts, checks, approvals, budgets, manual spend/invoices, reconciliation, leads, AI recommendation records, audit, UI | **Done (off by flag)** |
| 1 | Meta sync: account verification, spend and insights import, lead webhook, create campaigns **paused** | Needs `META_ADS_ACCESS_TOKEN` |
| 2 | Launch/pause/resume after approval, budget pacing alerts | |
| 3 | Other platforms (Google, TikTok) | |
| 4 | Per-staff logins and roles (today: owner + one login per business) | |
| 5 | AI insights, reports | |
| 6 | Automation rules (always behind approval) | |

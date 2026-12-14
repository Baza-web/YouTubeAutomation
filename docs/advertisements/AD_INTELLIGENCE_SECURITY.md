# Advertisements — security

## Secrets

- The Meta token is read only on the server from `META_ADS_ACCESS_TOKEN`. It is never stored in the database,
  never sent to the browser, never put in a URL, log line or error message. Pages only see `metaTokenConfigured: true/false`.
- Drive and social reads use the existing Composio connections on the server. No platform password is ever asked for or stored.
- Error messages shown to people are fixed texts (`AdRuleError`) or a generic "something went wrong". Raw errors stay in server logs.
- The Drive thumbnail proxy only fetches Google image hosts, with redirects refused, so it can't be pointed at other addresses.

## Who can do what

Ten roles (`access.ts`): Super admin, Advertising admin, Brand advertising manager, Campaign manager, Campaign approver,
Creative team, Lead manager, Financial controller, Advertising analyst, Viewer. Today only two are used, because the app has
one owner login and one login per business. Per-staff logins are Phase 4.

| Control | How |
|---|---|
| Brand isolation | Every service call re-checks the brand against the signed-in account; other brands answer "not found" |
| AI limits | AI actors can draft and recommend only. Approve, launch, budget approval, finance and settings are refused even if a role would allow them |
| Separation of duties | The person who asked can't approve. The owner can switch on "allow self-approval" in Settings (audited), needed while the owner is the only login |
| Approval integrity | An approval is tied to a hash of the full configuration and creative. Any material change voids it and supersedes pending requests; launch re-checks the hash |
| No accidental spend | Phase 0 never calls a create/launch endpoint. Phase 1 creates campaigns **paused**, once (unique request key), only after approval and only on a verified account |
| No silent budget growth | Increases wait for approval; a level can never exceed the level above it; nothing moves between brands |
| Financial history | Spend and invoices are insert-only with unique source references |
| Customer data | Lead phone and email are masked unless the role has `customer.data` |
| Audit | Every change, refusal of launch, approval and settings change is written to `AdAuditLog` (no update or delete path) |
| Drive and posts | Read-only; the original post is only referenced, never edited; Drive files are never moved, renamed or trashed |

## Rollout safety

- Off by default (`ADVERTISEMENTS_ENABLED`): with it off, the pages and APIs return 404 and the nav link is hidden.
- The schema change only adds new tables; nothing existing is altered.
- Tests refuse to run against any database that isn't local and remove the Meta token from their environment.

## Known gaps

- Only one owner login, so a true "someone else approves" needs either per-staff logins (Phase 4) or the self-approval switch.
- No Meta lead webhook or spend import until Phase 1; leads and spend are entered by hand until then.

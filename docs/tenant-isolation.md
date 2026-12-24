# Isolation Strategy

## Businesses, people and roles (SaaS phase 0, 2026-12-24)

- A **business** (`Account`) is the tenant. It owns brands and people. The
  first is Baza Group of Companies (`acct_house_baza`), the second Prime
  Holdings Group.
- The **platform owner** signs in with the admin sign-in. Only they can add,
  open or delete a business (`/admin`). By default they work in Baza Group;
  "Open" sets the `baza_open_company` cookie, which counts only together with
  a valid admin session.
- **Staff** (`StaffMember`) belong to one business: Owner, Manager, Editor,
  Viewer. What each may do is in `apps/api/src/account/roles.ts`
  (view / edit / approve / setup / own) and nowhere else.
- Nobody types a password for someone else. Adding a person makes a one-time
  link (7 days, only its hash is stored); the person sets their own password
  at `/join`. A new link is also the password reset.
- A staff session names the person and a version number. The person is read
  from the database on every request, so pausing, removing or changing a role
  counts at once.
- Every server action calls `assertOwnsBrand(brand, permission)` or
  `requirePermission(permission)`. Hidden buttons (`app/gate.tsx`) are only
  for tidiness; the server is what refuses.

# Brand isolation

## Model

A **brand** (e.g. "Tiny Tunes Studio") is the tenant. All brand-owned data
carries a `brandId`. There is no cross-brand aggregation view in Phase 0 —
if that's ever needed (e.g. a platform-wide analytics rollup for Baza
Group), it is an explicit, audited, separate read path, never a relaxed
filter on brand-scoped tables. Same stance GemLab takes for its Super
Admin / laboratory split.

## Phase 0 approach: shared database, application-layer isolation

Phase 0 is a single SQLite file, shared schema, `brandId` on every
brand-owned table (`ContentItem`; `ApprovalDecision` and `PublishLog`
inherit scoping transitively through `contentItemId`). Isolation is
enforced at the application layer:

- **`BrandScopedContentRepository`** is the only way application code
  reads or writes a `ContentItem`. It is constructed with a `BrandContext`
  resolved from the caller's own brand — never from a client-supplied id
  on the content item itself. `findById` and `setStatus` both re-check
  that the row's `brandId` matches the context's `brandId` and throw
  `CrossBrandAccessError` otherwise, even if the id itself is real and
  simply belongs to a different brand.
- Nothing upstream (`ContentPipelineService`, `ApprovalService`) talks to
  the raw Prisma client for `ContentItem`; they only hold a
  `BrandScopedContentRepository` instance.

This is one layer, not three, because Phase 0 has no HTTP server (no
request layer to guard) and no Postgres (no RLS to add). Both arrive in
Phase 1, at which point this becomes layer 1 of GemLab's three-layer
defense:

1. **Application layer (this, already here).** The scoped repository.
2. **Request layer (Phase 1+).** Once there's an HTTP server, a guard
   resolves `brandId` from an authenticated session/token, never from a
   request body or query param, before any handler runs.
3. **Database layer (Phase 1+, on Postgres).** Row-Level Security
   policies keyed on the brand id set at the start of each transaction —
   defense in depth, so a bug in layer 1 or 2 alone isn't enough to leak
   data across brands.

## What isolation must never depend on

- A client-supplied brand/tenant identifier in a request body or query
  string.
- Soft conventions ("just remember to filter by brandId") without
  structural enforcement — hence the repository class rather than
  "remember to add `where: { brandId }}` to every query."

## Testing requirement

Cross-brand isolation is a first-class automated test, not a manual
check: `apps/api/src/brand-scope.test.ts` asserts that Brand B cannot
read, list, or mutate a `ContentItem` belonging to Brand A, including by
using Brand A's real content id. This is Phase 0's acceptance scenario
#1 — see `docs/roadmap.md` and `PROGRESS.md`.

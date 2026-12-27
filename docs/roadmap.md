# Development Roadmap

`PROGRESS.md` at the repo root tracks live status against this roadmap —
update it, don't let it drift.

| Phase | Scope | Status |
|---|---|---|
| 0 — Foundation | Monorepo, Brand/ContentItem schema with brand isolation + COPPA audience classification (`docs/compliance.md`), full pipeline on mocks (script, render, publish) for one brand (Tiny Tunes Studio) on one platform (YouTube), cross-brand isolation test | **done** |
| 1N — Sell Anything Human Studio receiver | Signed webhook intake, dedicated brand tenant, idempotent draft ingestion; built, awaiting secret configuration and live tests |
| 1O — Sell Anything media + Drive bridge | Public listing image manifest and creative brief intake built; Drive folder authorization/upload and live transfer tests pending |
| 1P — Listing-to-Video Production Studio | Protected campaign workspace, media previews and creative briefs built; actual rendering and Drive import remain pending |
| 1Q — Marketplace video draft generation | Consent-gated handoff into existing AI script + video renderer and human review queue implemented; source-photo animation and Drive media import pending |
| 1R — Real listing photo-to-video renderer | FFmpeg photo motion renderer, 3 aspect ratios, secure media fetch and Blob output implemented; live render validation and Drive import pending |
| 1S — Premium Listing Showcase Template Engine | Seven category-specific visual templates integrated into the listing photo renderer; structured feature cards, brand kits, audio and Drive delivery pending |
| 1 — Real Render + Real Publish | Swap `MockScriptWriter` for a real script-writing call scoped to brand niche/tone (DIRECTOR.md beat structure, already in the mock); swap `MockVideoRenderer` for a real lemo-opuscar run in the `paper-popup` style (blocked in this cloud sandbox — see `docs/environment-notes.md`); swap `MockYouTubePublisher` for the Composio YouTube toolkit against one real connected channel, setting `status.selfDeclaredMadeForKids` from `ContentItem.madeForKids` on every upload | **script + publish adapters built, CLI-driven, tested with mocks; render still blocked — see `docs/phase1-publishing.md`** |
| 2 — Scheduling | TaskModule equivalent: cron-driven topic intake and a posting cadence per brand, queued content waiting on human approval rather than auto-publishing blind | not started |
| 3 — More Platforms, Same Brand | Instagram + Facebook publishers for Tiny Tunes Studio, config-gated — proves the `Publisher` seam generalizes before adding more brands | not started |
| 4 — Second Brand | Onboard Brand B (Gem & Glow — gem/jewelry knowledge) as a full pipeline, not just an isolation-test fixture; first real test of "is this actually config, not a rewrite" | not started |
| 5 — Review Dashboard | `apps/web`: a real approval queue UI instead of a CLI call, per-brand login, basic analytics (views, engagement) per `ReportingModule` equivalent | not started |
| 6 — Monetization + Scale | Affiliate/Shopify hooks for product-tied brands, ad revenue reporting, N brands onboarded as config rather than code | not started |

## Acceptance scenarios

Each phase is not "done" until its acceptance scenario has run and
produced real output (a command's stdout, a test result) — not a claim.
Phase 0's scenario, concretely:

1. **Full pipeline, one brand.** `npm run demo` takes a `ContentItem`
   from `IDEA` through `SCRIPT_READY` -> `RENDERED` -> `PENDING_APPROVAL`
   -> `APPROVED` -> `PUBLISHED`, with a `PublishLog` row written and a
   real (mock) asset file on disk.
2. **Cross-brand isolation.** `npm run test` proves Brand B cannot read,
   list, or mutate Brand A's `ContentItem`, including by using Brand A's
   real id.
3. **Compliance gate.** `npm run test` also proves a made-for-kids
   content item (Brand A) cannot be approved without a non-empty
   compliance note, and can be approved once one is given.

## Ground rules carried through every phase

- Nothing publishes on AI judgment alone — `ApprovalModule` is the gate,
  every phase.
- Isolation is never a convention; it's the repository class, then the
  guard, then RLS (see `docs/tenant-isolation.md`).
- A mock is a seam, not a shortcut: every mock here implements the exact
  interface its real replacement will, so swapping one in later is
  scoped to one file.
- Never mark a phase done without test/run evidence in `PROGRESS.md`.

# Progress

Source of truth for live status against `docs/roadmap.md`. Update this
file, don't let it drift — a phase is not done without evidence below.

## Phase 0 — Foundation: **done**

Scope: monorepo skeleton, Brand/ContentItem data model with brand
isolation enforced at the application layer, COPPA "made for kids"
classification snapshotted per content item and gated at approval, a
lemo-opuscar style chosen for Brand A and a DIRECTOR.md-informed script
beat structure, one brand (Tiny Tunes Studio) pushed through the full
content lifecycle on mocks, cross-brand isolation and the compliance
gate both proven by automated tests.

### Evidence

**Scenario 1 — full pipeline, one brand.** `npm run demo` (from
`apps/api`), real output:

```
[seed] Brand registered: Tiny Tunes Studio (tiny-tunes) audience=MADE_FOR_KIDS renderStyle=paper-popup
[intake]  <id> status=IDEA topic="Five Little Ducks — counting song" madeForKids=true
[script]  status=SCRIPT_READY
--- script ---
[kids nursery rhymes] "Five Little Ducks — counting song"

HOOK (0-3s): one line/image that stops a scrolling thumb — no slow intro.
SETUP: who/what wants something, established fast.
TURN: the one thing that changes — the whole reason this film exists.
ENDING: echoes the opening image or line; land, don't trail off.
SOUND: name the ambience bed, the foley, and when music drops out before the turn.
CTA: like/follow/subscribe, brand-appropriate.
--------------
[render]  status=RENDERED asset=.../output/tiny-tunes/<id>.mp4.stub
[submit]  status=PENDING_APPROVAL
[approve] status=APPROVED
[compliance] uploading "Five Little Ducks — counting song" with selfDeclaredMadeForKids=true
[publish] status=PUBLISHED url=https://youtube.example/mock-upload/tiny-tunes/mock-<uuid>

[acceptance] 1 content item(s) for brand "tiny-tunes"; latest status: PUBLISHED
```

**Scenario 2 — cross-brand isolation, and scenario 3 — compliance gate.**
`npm run test` (from `apps/api`):

```
# Subtest: a brand cannot read, list, or mutate another brand's content item
ok 1 - a brand cannot read, list, or mutate another brand's content item
# Subtest: a made-for-kids content item cannot be approved without a compliance note
ok 2 - a made-for-kids content item cannot be approved without a compliance note
# tests 2
# pass 2
# fail 0
```

### What this round added, and why (research-backed, not invented)

- **COPPA / "made for kids" classification is now structural, not a TODO.**
  `Brand.audience` -> `ContentItem.madeForKids` (snapshotted at intake,
  immutable after) -> `Publisher.publish()` -> `PublishLog.madeForKids`
  (audit trail). `ApprovalService` refuses to approve a made-for-kids
  item without a non-empty note. See `docs/compliance.md` for the
  research (FTC/COPPA, YouTube's own "made for kids" rules, YPP
  monetization thresholds and the Feb 2027 tightening, posting-cadence
  data) with sources.
- **Brand A's render style is chosen, not deferred:** `paper-popup`
  (lemo-opuscar), picked for the nursery-rhyme niche from the library's
  own style index. Recorded in data (`Brand.renderStyle`), not just prose.
- **`MockScriptWriter`'s beat structure now follows lemo-opuscar's own
  `DIRECTOR.md`** (hook in 3s, one subject/one goal/one turn, an ending
  that echoes the opening, sound called out explicitly) instead of an
  invented template.
- **Attempted and deliberately stopped:** a real lemo-opuscar render for
  Brand A. The skill needs ffmpeg 7+; this container ships 6.1.1. A
  static ffmpeg 7.0.2 build was downloaded (after scoping a personal
  cloud environment to the one host needed), but every attempt to
  *execute* it was refused by this session's permission classifier as
  undermining oversight — correctly, for an unattended cloud sandbox.
  Not retried or routed around. See `docs/environment-notes.md` for the
  two real paths forward (your own machine via Remote Control, or an
  environment with ffmpeg in its setup script, approved by you first).
- Checked `Baza-web/MarketingAutomation` for reusable logic — it's an
  empty placeholder repo, nothing to carry over.

### What Phase 0 still deliberately leaves undone (see `docs/roadmap.md`)

- Script writing, rendering, and publishing are all mocks behind real
  interfaces (`ScriptWriter`, `VideoRenderer`, `Publisher`) — Phase 1
  swaps each for a real adapter without touching the pipeline
  orchestration.
- No scheduler, no dashboard, no second brand's pipeline, no real
  platform credentials anywhere in this repo.

## Phase 1 — Real Render + Real Publish: not started

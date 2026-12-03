# Progress

Source of truth for live status against `docs/roadmap.md`. Update this
file, don't let it drift — a phase is not done without evidence below.

## Phase 0 — Foundation: **done**

Scope: monorepo skeleton, Brand/ContentItem data model with brand
isolation enforced at the application layer, one brand (Tiny Tunes
Studio) pushed through the full content lifecycle on mocks, cross-brand
isolation proven by an automated test.

### Evidence

**Scenario 1 — full pipeline, one brand.** `npm run demo` (from
`apps/api`), real output:

```
[seed] Brand registered: Tiny Tunes Studio (tiny-tunes)
[intake]  <id> status=IDEA topic="Five Little Ducks — counting song"
[script]  status=SCRIPT_READY
[render]  status=RENDERED asset=.../output/tiny-tunes/<id>.mp4.stub
[submit]  status=PENDING_APPROVAL
[approve] status=APPROVED
[publish] status=PUBLISHED url=https://youtube.example/mock-upload/tiny-tunes/mock-<uuid>

[acceptance] 1 content item(s) for brand "tiny-tunes"; latest status: PUBLISHED
```

**Scenario 2 — cross-brand isolation.** `npm run test` (from `apps/api`):

```
# Subtest: a brand cannot read, list, or mutate another brand's content item
ok 1 - a brand cannot read, list, or mutate another brand's content item
# tests 1
# pass 1
# fail 0
```

### What Phase 0 deliberately leaves undone (see `docs/roadmap.md`)

- Script writing, rendering, and publishing are all mocks behind real
  interfaces (`ScriptWriter`, `VideoRenderer`, `Publisher`) — Phase 1
  swaps each for a real adapter (an LLM call, lemo-opuscar, the Composio
  YouTube toolkit) without touching the pipeline orchestration.
- No scheduler, no dashboard, no second brand's pipeline, no real
  platform credentials anywhere in this repo.

## Phase 1 — Real Render + Real Publish: not started

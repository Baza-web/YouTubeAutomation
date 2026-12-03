# Baza Content Engine

A multi-brand, multi-platform AI content automation studio. Add brands
(YouTube/Instagram/Facebook, different niches, different accounts) as
config, not as rewrites, and run an automated — but human-approved —
content pipeline for each.

**Phase 0** (done): one brand (Tiny Tunes Studio, kids nursery rhymes,
YouTube), one content item, pushed end to end through the full lifecycle
on mocked script/render/publish steps, with brand isolation and a COPPA
"made for kids" compliance gate both enforced and tested.

**Phase 1** (in progress): real agents behind those same mocked
seams — `npm run agent:create -- --brand=<slug> --topic="<topic>"` runs
one instruction through intake, script, render, and submit-for-approval;
`agent:approve` is the one mandatory human step; `agent:publish` goes
out through the real, already-connected YouTube account once approved.
See `docs/phase1-publishing.md` for exactly what's real, what's still
mocked, and what's open. See `docs/roadmap.md` for what's next and
`PROGRESS.md` for status with evidence.

Architecture and module boundaries are carried over from
[`Baza-web/GemLab`](https://github.com/Baza-web/GemLab) (a brand here is
what a laboratory tenant is there); the render engine's eventual real
implementation is [`lemo-opuscar`](https://github.com/lemomo-ai/lemo-opuscar)
(installed as a Claude Code skill: `/lemo-opuscar:lemo-opuscar`), which
makes finished short films entirely in code — no stock footage, no
per-video generation API cost. See `docs/architecture.md`, and
`docs/compliance.md` for the COPPA/monetization/cadence research this
phase is built on, and `docs/environment-notes.md` for why this cloud
sandbox couldn't run a real render.

## Quickstart

Requires Node 20+.

```sh
npm install
npx prisma generate --schema=apps/api/prisma/schema.prisma
npm run db:push          # creates apps/api/prisma/dev.db
npm run demo             # runs one content item through the full pipeline
npm run test             # proves brand isolation

# Instruction-driven agent CLI (Phase 1 — docs/phase1-publishing.md):
npm run agent:create -- --brand=tiny-tunes --topic="Five Little Ducks"
npm run agent:approve -- --id=<id> --note="<compliance note>"
npm run agent:publish -- --id=<id>
```

## Layout

```
apps/api/      the modular monolith: Brand/Content/Render/Approval/
               Integration/Pipeline modules (see docs/architecture.md)
packages/shared/  cross-app contracts (Platform, ContentStatus, DTOs)
docs/          architecture, brand isolation strategy, roadmap, compliance research
PROGRESS.md    live status against the roadmap, with run evidence
```

## Brands configured so far

| Brand | Niche | Audience | Render style | Platforms enabled | Pipeline status |
|---|---|---|---|---|---|
| Tiny Tunes Studio (`tiny-tunes`) | kids nursery rhymes | MADE_FOR_KIDS | paper-popup | YouTube | full Phase 0 demo pipeline |
| Gem & Glow (`gem-and-glow`) | gem & jewelry knowledge | GENERAL | — (not chosen) | YouTube, Instagram | registered only, for the isolation test — no pipeline run yet |

Adding a brand is `BrandService.register(...)` plus a
`buildPipelineForBrand(...)` call (see `apps/api/src/bootstrap.ts`); it
does not touch the pipeline, approval, or isolation code.

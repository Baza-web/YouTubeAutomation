# Baza Content Engine — System Architecture

Platform Owner: Baza Group
Product: multi-brand AI content automation studio
First brand: Tiny Tunes Studio (kids nursery rhymes, YouTube)
Lineage: the module shape and tenancy discipline here are carried over
from [`Baza-web/GemLab`](https://github.com/Baza-web/GemLab)'s architecture —
a "laboratory" tenant there is a "brand" here, and a "certificate" there is
a "published post" here. Read `docs/tenant-isolation.md` before touching
anything brand-scoped.

## 1. Shape of the system

A **modular monolith**, same reasoning as GemLab: one backend process,
clearly bounded modules, explicit interfaces between them. Microservices
are deferred until a module has a measured, specific reason to split out
(independent scaling, a different runtime). Phase 0 doesn't even stand up
an HTTP server yet — there's no dashboard or external API consumer to
serve, so the modules are plain TypeScript service classes with the exact
same boundaries a NestJS wrapper would have. Phase 1 wraps them in NestJS
controllers once something actually needs to call this over HTTP (a
dashboard, a webhook receiver) — the module split does not change, only
the transport in front of it.

```
apps/
  api/        the modular monolith (Phase 0: library + CLI; Phase 1+: + NestJS HTTP)
packages/
  shared/     cross-app contracts (Platform, ContentStatus, DTOs) — no business logic
```

## 2. Modules (Phase 0)

```
BrandModule        brand registry: slug, name, niche, enabled platforms
  (tenancy)        BrandContext + BrandScopedContentRepository — every
                    content read/write for a brand goes through here
ContentModule       ContentItem lifecycle (see docs/roadmap.md for the
                    full status machine)
RenderModule        ScriptWriter + VideoRenderer interfaces; Phase 0 ships
                    mocks, Phase 1 wires a real script-writing call and
                    the lemo-opuscar render pipeline behind the same seams
ApprovalModule      the one mandatory human gate: AI generates, a human
                    decision is what moves PENDING_APPROVAL -> APPROVED
IntegrationModule    Publisher interface, one implementation per platform,
                    config-gated per brand (a brand only gets the
                    publishers for the platforms it enabled). Phase 0
                    ships a mock YouTube publisher; Phase 1 wires the
                    Composio YouTube toolkit instead of hand-rolled OAuth
PipelineModule       ContentPipelineService — orchestrates intake ->
                    script -> render -> submit -> (approval) -> publish,
                    depends only on the interfaces above
```

Every module communicates through injected services/interfaces in-process,
not HTTP, same as GemLab — that's what keeps a monolith splittable later
without a rewrite.

## 3. Data

Phase 0: SQLite, zero external dependencies, so the pipeline and the
isolation test run anywhere with just Node installed. Schema in
`apps/api/prisma/schema.prisma`. See `docs/tenant-isolation.md` for why
this upgrades cleanly to Postgres + Row-Level Security later without a
schema rewrite.

## 4. Why a mock-first Phase 0

Three real integrations (an LLM for scripts, lemo-opuscar for rendering,
Composio/OAuth for publishing) are each a real chunk of work with their
own failure modes, costs, and account setup. Phase 0 proves the
*pipeline* — the states, the transitions, the brand isolation, the
approval gate — is correct before spending a single API call or render
minute on it. Each mock sits behind the same interface its real
replacement will implement, so swapping one in is Phase 1 work scoped to
exactly one file, not a redesign.

## 5. What's deliberately not here yet

- A web dashboard (`apps/web`) — nothing to show yet until there's more
  than one brand and more than a CLI demo.
- Real script generation, real rendering, real publishing.
- More than one brand's worth of full pipeline (Brand B/Gem & Glow exists
  only as a second tenant for the isolation test — see `docs/roadmap.md`).
- A scheduler/cron (TaskModule equivalent) — nothing to schedule until the
  pipeline runs on real adapters.

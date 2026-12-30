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

## Phase 1 — Real Render + Real Publish: **in progress**

Scope: real agents behind the existing seams, driven by one instruction
each, from "give instructions" to "needful from creating to
publishing." See `docs/phase1-publishing.md` for the full detail —
summary here.

### Evidence

**Real adapters built:**
- `AIScriptWriter` — calls Claude's Messages API directly, kids-safety
  constraints applied when `audience === 'MADE_FOR_KIDS'`. Not yet
  live-tested (`ANTHROPIC_API_KEY` must be added as an environment
  variable by you — network secrets can't cover Anthropic's own hosts).
- `ComposioYouTubePublisher` — uploads via the already-connected
  YouTube account, then a direct `proxyExecute` call to the YouTube
  Data API to set `selfDeclaredMadeForKids` (resolved a real gap:
  neither of Composio's prebuilt YouTube tools exposes that field —
  checked their live schemas, not assumed). Schemas for both calls
  confirmed against the installed `@composio/core@0.31.0` package's own
  type definitions, not just docs prose. Found and fixed a real
  plumbing bug this round: Node's `fetch` doesn't honor this sandbox's
  proxy by default, so the saved Composio credential was never reaching
  the request at all (confirmed via a `curl` comparison — same
  placeholder header, different masked key back — then fixed with
  `NODE_USE_ENV_PROXY=1` on the relevant npm scripts). The remaining
  401 turned out not to be a bad key: the dashboard key was an
  MCP-client credential (`x-consumer-api-key`, OAuth-based), not a
  project API key — confirmed by testing it under that header and
  getting a different error entirely (`Invalid dashboard JWT`). The
  real resolution needs no separate key at all: this account's Composio
  connection already authenticates this Claude session directly
  (confirmed via `COMPOSIO_MANAGE_CONNECTIONS`, real active YouTube
  connection returned), same trust model as this session's GitHub
  access. See `docs/phase1-publishing.md`.

**Orchestrator CLI — tested end to end, 2026-12-03** (`npm run
agent:create` / `agent:approve` / `agent:publish`), mocks only (no
credentials set), real output:

```
$ npm run agent:create -- --brand=tiny-tunes --topic="Baby Shark counting song"
[agent] ANTHROPIC_API_KEY not set — falling back to MockScriptWriter (deterministic placeholder script).
[agent] COMPOSIO_USER_ID not set — falling back to MockYouTubePublisher (no real upload).
[intake] cmx7867ks0001u1rxanmnanvz madeForKids=true platform=YOUTUBE
[script] status=SCRIPT_READY
[render] status=RENDERED asset=.../output/tiny-tunes/cmx7867ks0001u1rxanmnanvz.mp4.stub
[submit] status=PENDING_APPROVAL

$ npm run agent:approve -- --id=cmx7867ks0001u1rxanmnanvz
Error: Content item ... is made-for-kids; approval requires a note confirming the compliance checklist was reviewed

$ npm run agent:approve -- --id=cmx7867ks0001u1rxanmnanvz --by=mustafa --note="Reviewed kids checklist, no ads/comments/cards."
[approved] cmx7867ks0001u1rxanmnanvz status=APPROVED

$ npm run agent:publish -- --id=cmx7867ks0001u1rxanmnanvz
[publish] COMPOSIO_USER_ID not set — publishing through MockYouTubePublisher (no real upload).
[compliance] uploading "Baby Shark counting song" with selfDeclaredMadeForKids=true
[publish] status=PUBLISHED url=https://youtube.example/mock-upload/...
```

The approval gate and compliance-note requirement both still hold
through the new CLI path, not just the original demo script. Phase 0's
own demo/test evidence above was re-run after these changes and is
unchanged.

### What's still genuinely open (see `docs/phase1-publishing.md`)

- Render: needs a session with real ffmpeg 7+ (an environment is
  provisioned for this; a fresh session on it should get it
  automatically) or Remote Control to your machine. Not solvable as a
  backend credential the way script-writing and publishing were.
- Composio: no standalone project API key needed for now — the real
  publish step can run through an agent session's own already-connected
  Composio access (same as GitHub), confirmed live via
  `COMPOSIO_MANAGE_CONNECTIONS`. `ComposioYouTubePublisher` (the
  standalone-backend path) stays for when this needs to run fully
  unattended, on a schedule, with no agent session involved.
- The exact local-file-upload shape for `videoFile` is a documented
  best guess, untested against a real asset.

## Phase 1.5 — Live dashboard at youtube.baza-boutique.com: **done**

Scope: turn the CLI into something you can actually use day to day —
a web dashboard on a real Postgres database, deployed, on your own
domain — without changing any of the pipeline/approval logic above.

### Evidence

**Database:** a dedicated Supabase Postgres project (not the existing
Ceylon Tea one — brand/tenant isolation extends to infrastructure,
not just application code). `apps/api/prisma/schema.prisma` now
targets Postgres (`DATABASE_URL` pooled, `DIRECT_URL` direct). This
sandbox's egress proxy only tunnels HTTPS, never raw TCP, so
`prisma db push`/`migrate` can't run from here against any real
Postgres host — worked around by applying the schema and seed data
through Supabase's HTTPS Management API instead.

**Dashboard:** `apps/web` — a Next.js 15 app reusing `@baza/api`'s
services directly (`prisma`, `BrandService`, `ApprovalService`,
`ContentPipelineService`) with zero changes to pipeline orchestration.
Create/approve/publish are Server Actions that mirror the
`agent:create`/`agent:approve`/`agent:publish` CLI exactly, including
the made-for-kids compliance-note gate. Build verified locally
(typecheck + compile) before deploying.

**Deployed:** Vercel project `web` (team `ceylon-tea`, the account's
existing GitHub integration — it auto-deploys this repo on every
push), production deployment `dpl_6PD8WsEandp778aZHivnDvbfcHjH` is
`READY`/`PROMOTED` with `DATABASE_URL`/`DIRECT_URL` set as sensitive
project env vars. Confirmed via the Vercel API, not just a green
build.

**Domain:** `youtube.baza-boutique.com` requested as a custom domain
on the `web` project. The project's deployment protection is
`all_except_custom_domains` — meaning the `*.vercel.app` URLs
correctly show a Vercel auth wall (by design, protecting the raw
deployment URL) while the custom domain, once verified, will be
publicly reachable with no wall. DNS (CNAME + `_vercel` TXT
ownership-verification record) submitted to Hostinger alongside the
two subdomains (`tea`, `managetea`) already pointed at Vercel for the
Ceylon Tea storefront — not yet confirmed propagated/verified as of
this writing.

**Fixed:** the deployment was 500ing on every page load. Root cause
was a wrong Supavisor pooler hostname for `DATABASE_URL` — this
project's shard is `aws-2-us-east-1.pooler.supabase.com`, not `aws-0`
(each Supabase project is pinned to a specific numbered shard;
confirmed via `SUPABASE_GET_PROJECT_SUPAVISOR_CONFIG`, not assumed by
analogy with another project). A temporary `/api/debug` route was
added to surface the real Prisma error (Vercel's log-retrieval tools
didn't return runtime errors), confirmed the fix, then was removed —
it exposed raw DB error internals and had no reason to stay live.
Confirmed working: `{"ok":true,"brandCount":2}` from the live
deployment, and the dashboard itself renders both brands correctly —
screenshotted for evidence.

**Per-brand social connections:** each brand can now connect its own
YouTube, Instagram, and Facebook account independently, via a
"Connect" button on its dashboard card — not a shared/global account.
Built on Composio's OAuth brokering (`connectedAccounts.link()`): this
app never sees or stores a password. One Composio "user" per brand
(`brand.slug`) keeps the connected accounts isolated the same way the
rest of the app is brand-scoped. New `SocialConnection` table
(migrated onto the live Supabase project via
`SUPABASE_BETA_RUN_SQL_QUERY`, the same HTTPS-API workaround as the
rest of this phase) tracks status (`PENDING`/`CONNECTED`/`FAILED`) and
the external account label per brand+platform. New routes:
`/api/connections/start` (redirects to the provider's real OAuth
login) and `/api/connections/callback` (confirms the result with
Composio and persists it). Build verified locally
(`prisma generate && next build`) before pushing.

### What's still genuinely open

- ~~`COMPOSIO_API_KEY` is not set on Vercel yet~~ — **done.** Added by
  the user directly in Vercel's dashboard (`web` project → Settings →
  Environment Variables, Production), then picked up by a fresh
  deployment. Confirmed live by fetching the deployed dashboard and
  checking the "not configured" banner is gone — the Connect buttons
  for YouTube/Instagram/Facebook are now live on all three brands.
  Clicking Connect still needs to be exercised end-to-end against a
  real account to confirm the full OAuth round trip, but the
  configuration blocker is resolved.
- ~~Domain verification for `youtube.baza-boutique.com`~~ — **done.**
  Root cause of the earlier stuck DNS: `HOSTINGER_VALIDATE_DNS_RECORDS`
  only validates and never writes to the live zone, despite returning
  "Request accepted" — confirmed by re-reading the zone immediately
  after calling it. The user added the CNAME (`youtube` →
  `8c656e15e7ba48f7.vercel-dns-017.com.`) and the `_vercel` TXT
  verification record directly in Hostinger's hPanel. Vercel's domain
  config check now shows `misconfigured: false`,
  `VERCEL_VERIFY_PROJECT_DOMAIN` returned `verified: true`, and
  `https://youtube.baza-boutique.com` serves the dashboard (HTTP 200,
  confirmed via curl) — it no longer needs the `*.vercel.app` URL or
  the deployment-protection bypass.
- `ANTHROPIC_API_KEY` is not set on the Vercel project yet, so the
  live dashboard's "create" action still falls back to
  `MockScriptWriter` — real script-writing needs that key added.
  Publish, as of Phase 2 below, already reads the brand's own
  connected account rather than a global env var.
- Render is still mocked pending real ffmpeg (see Phase 0 above).

## Phase 2 — Scale to many brands + TikTok + real per-brand publishing: **in progress**

Scope: the user asked for unlimited brands, each with its own simple
Instagram/Facebook/YouTube/TikTok login, switching between many
connected accounts (e.g. 30 YouTube channels), AI-written content, and
streamlined posting. Most of this was already true by construction —
each brand's Composio connection is isolated by `brand.slug` as the
Composio user id — so this phase closes the remaining gaps rather than
rebuilding anything.

### Evidence

**Self-serve brand creation:** a collapsible "Add a brand" form on the
dashboard (`createBrand` Server Action in `apps/web/app/actions.ts`)
calling the existing `brandService.register()` — brand #3 through #30
no longer need the CLI/seed script. Slug is derived from the name and
checked for collisions before creating (register() itself is an
upsert, which would silently overwrite an existing brand by slug
instead of erroring, so the new brand-count check guards against
that).

**TikTok as a 4th connectable platform:** `CONNECTABLE_PLATFORMS` and
`TOOLKIT_SLUG` in `social-connection.service.ts` now include `TIKTOK`
(Composio toolkit slug `tiktok`) — the Connect/Disconnect UI, OAuth
start/callback routes, and `SocialConnection` table all already took
the platform as a type parameter, so this was a 2-line change plus a
`CONNECTION_LABEL` entry in `page.tsx`. `Platform` in
`packages/shared` already included `TIKTOK` from Phase 0.

**Publish wired to the brand's own connected account:**
`buildAgentPipelineForBrand` in `apps/api/src/bootstrap.ts` is now
async and calls `socialConnectionService.getConnectedAccount(brand.id,
'YOUTUBE')` instead of reading a single global `COMPOSIO_USER_ID` env
var. A brand with a `CONNECTED` row gets a real
`ComposioYouTubePublisher` using `userId: brand.slug` (the same
identity its Connect button established); a brand with no connected
account falls back to `MockYouTubePublisher` with a warning naming
that brand specifically. All CLI (`agent-approve`, `agent-create`,
`agent-publish`) and dashboard (`actions.ts`) call sites updated to
`await` the now-async function. This is the piece that makes "switch
between my 30 YouTube accounts" literally true at publish time, not
just at Connect time — each brand always publishes through its own
account, never another brand's, with no shared env var to misconfigure.

**Brand-scale UX:** a brand-name jump nav (plain anchor links, no
client JS) appears once there are more than 3 brands, and each
brand section got a stable `#brand-<slug>` anchor.

**Edit/delete a brand:** a collapsed "Edit / delete this brand"
section per brand. Edit (`updateBrand` action → `BrandService.update`)
covers name/niche/audience/render style/platforms — slug is
deliberately immutable, since it's the Composio user id every existing
connection is already keyed under; renaming it would orphan those
connections rather than move them. Delete (`deleteBrand` action →
`BrandService.delete`) best-effort revokes the brand's upstream
Composio connections first, then cascades the local rows
(`ApprovalDecision` → `PublishLog` → `ContentItem` →
`SocialConnection` → `Brand`) in one transaction. Guarded by typing
the brand's own slug back into a confirm field — irreversible, so no
one-click delete.

**Diagnosed (not yet fixed): wrong Composio key type on Vercel.** The
live dashboard's Connect button returned `401 Invalid API key:
ck_**kyHY`. Root cause: `ck_` is a Composio *consumer* key (personal
"For You" session key, sent as `x-consumer-api-key`) — the SDK this
app uses needs a *project* API key instead (`ak_` prefix, from inside
a Composio Project's own Settings → API Keys, sent as `x-api-key`).
Whoever set `COMPOSIO_API_KEY` on Vercel grabbed the wrong one. Fix is
on the user: replace the Vercel env var value with the `ak_...` key
from the project, then redeploy.

**Fixed:** the user replaced `COMPOSIO_API_KEY` on Vercel with the real
`ak_` project key (from the Project's own Settings → API Keys) and
redeployed — confirmed via a direct Composio call reaching YouTube's
real API (see Phase 3 below).

### What's still genuinely open

- Real per-brand publishing still only covers YouTube
  (`ComposioYouTubePublisher`) — Instagram/Facebook/TikTok publish
  real-adapters don't exist yet, only the Connect/Disconnect OAuth
  side. Content items can be created for those platforms, but
  `pipeline.publish()` for them still needs a real adapter the same
  shape as the YouTube one before it does anything beyond mock.
- `ANTHROPIC_API_KEY` not set — see above.
- No bulk/CSV brand import — each brand is still added one at a time
  through the dashboard form (fine for human-paced onboarding of 30
  brands; would need a different UI for hundreds).
- Marketing-skill plugin suggestions (Hyper Marketing, Anthropic's own
  Marketing plugin) were offered for *this chat's* content/strategy
  work — they don't touch the deployed app and aren't part of this
  phase's evidence.

## Phase 3 — Moodboards + AI brainstorming + recurring automation: **in progress**

**Scope decision, explicitly confirmed with the user:** build the
moodboard/brainstorm/caption pipeline now; leave video rendering
mocked until OpenAI's current video-gen pricing/availability is
confirmed directly (this sandbox can't reach openai.com to verify it —
that's a network restriction on this session, not on the deployed app,
which can call OpenAI fine once a provider is chosen). The user also
asked for heavy AI automation with humans only in the loop for
approvals, and for competitor links to feed ongoing brainstorming
("keep going") rather than one-off manual prompts.

**Schema:** `Moodboard` (one per brand — tone notes, content pillars,
competitor links, reference image URLs, all JSON-encoded string
arrays except toneNotes) and `ContentItem.caption` (the social-post
caption text, separate from `scriptText`, the film's internal beat
structure). Migrated directly against the live Supabase project via
`SUPABASE_BETA_RUN_SQL_QUERY` — this sandbox has no raw-TCP network
access to Postgres (`prisma migrate`/`psql` both fail to resolve the
DB host here), only HTTPS, so DDL went through Supabase's Management
API instead. There's no tracked migration history in this repo (`db
push`-style schema, matching how earlier phases set the DB up), so
this followed the same convention rather than introducing one.

**Idea generation:** new `IdeaGenerator` interface, `AIIdeaGenerator`
(real — one Anthropic call per brainstorm batch, returns structured
JSON: topic + ready-to-post caption + platform) and
`MockIdeaGenerator` (deterministic fallback), chosen by
`ANTHROPIC_API_KEY` presence exactly like `AIScriptWriter`/
`MockScriptWriter` already were. Competitor links are passed to the
model as plain-text inspiration context, not fetched or scraped —
real competitor-content ingestion (e.g. pulling a competitor's actual
recent YouTube titles) is a deliberate follow-up, not done here: the
YouTube Data API's read calls share Composio's managed-app quota,
which this session already hit once (`403 quotaExceeded`) just
listing one channel's own details — doing that per-competitor on
every brainstorm run would burn through it fast. Needs a dedicated
custom Google OAuth app (see the Composio diagnostic note below)
before that's worth building.

**Automation shape — "less human, more AI, only approvals":**
`ContentPipelineService.brainstorm(moodboard, count)` doesn't just
create ideas; it pushes every one of them straight through
`generateScript` → `render` → `submitForApproval` in the same call.
A human only ever sees a PENDING_APPROVAL item with its caption and
script already attached — Approve/Reject is the one manual step left,
matching the approval gate that was already mandatory everywhere else
in this app.

**Dashboard:** a per-brand "Moodboard" section (tone notes + three
one-URL/pillar-per-line textareas: content pillars, competitor links,
reference images) plus a "Brainstorm ideas now" button with a count
field. Content items now show their caption alongside the existing
script preview.

**Recurring automation ("keep going"):** `/api/cron/brainstorm`, a
protected route (refuses every request unless `Authorization: Bearer
<CRON_SECRET>` matches — Vercel sends that header automatically on
scheduled invocations) that runs `brainstorm` for every brand that has
a moodboard, 2 ideas each. `apps/web/vercel.json` schedules it daily
(Hobby-plan Vercel cron jobs are capped at once/day). `CRON_SECRET`
was generated here and set directly on Vercel (never shown in chat) —
nothing else to configure for this to start running on its own once
deployed.

**Verified Composio actually works, separately from this feature:**
walked the user through finding their real Composio *Platform* project
(not "For You") to get the `ak_` key the app needs, confirmed the fix
by making a real, read-only `YOUTUBE_LIST_CHANNELS` call through this
session's own already-connected YouTube account — it reached Google's
live API (proof: a `403 quotaExceeded` only happens *after* successful
auth; an invalid key gives 401). Root cause of the quota hit: this
connection uses Composio's shared/managed Google OAuth app by default,
whose YouTube quota is shared across Composio's users. For 30 real
channels at scale, a custom Google Cloud OAuth app registered in
Composio's auth config (dedicated quota, independent of other users)
will be worth doing before connecting all of them — not done yet,
just diagnosed.

**Also installed:** the official `composio` Claude Code skill
(`ComposioHQ/composio`, via `npx skills add`) — For You vs. Platform
routing, credential types, setup/debugging guidance. Lives at
`.agents/skills/composio` (symlinked from `.claude/skills/composio`),
reviewed in full before committing; pure documentation, no app code.

**Declined, for the record:** `github.com/SegFault42/HeliosGen` — a
standalone macOS desktop app (Tauri + kie.ai), not a Claude Code skill
and not something with any social-publishing capability. Not
installed; nothing from it is in this repo.

### What's still genuinely open (Phase 3)

- Real video rendering (replacing `MockVideoRenderer`) — deliberately
  deferred until the user confirms a video-gen provider's actual
  current pricing/availability themselves (see scope decision above).
- Live competitor-content ingestion for brainstorming (see Idea
  generation above) — needs a dedicated Composio YouTube auth config
  first, to avoid sharing the already-exhausted managed quota.
- `ANTHROPIC_API_KEY` still not set on Vercel — brainstorming and
  script-writing both still fall back to their deterministic mocks in
  production until it is.
- The cron route is deployed and scheduled but hasn't fired yet at
  time of writing — first real run is today's scheduled time
  (`0 13 * * *` UTC); worth checking Vercel's cron logs after that to
  confirm it actually ran and skipped brands with no moodboard set up
  yet.

## Phase 3b — Each brand gets its own engine page

Researched `github.com/kushalsamani/social-media-ai-agent` per the
user's request first — a small, unmaintained CrewAI content-drafting
tool with no scheduling, posting, or approval features (out of scope
by its own README). Declined to install anything from it, same as
HeliosGen earlier; nothing from it is in this repo.

The actual, actionable ask underneath it: "Each brand will have its
own platform when we click and see the pendings and schedules... so
every brand will have its own engine working." The dashboard's old
shape was one page with every brand's full management UI (edit form,
moodboard, connections, content list) all rendered inline and
scrolled through — it didn't scale past a handful of brands and had
no dedicated "this brand's queue" view.

**What changed:**
- `/` is now a lightweight brand list: name, niche, platforms, a
  pending-approval count badge, linking into each brand.
- `/brands/[slug]` is new — one brand's full engine: its moodboard +
  brainstorm controls, its platform connections, its "New content"
  form, and its content split into two sections: **Pending your
  approval (N)** first, then **Schedule & history** below. This is
  the literal "pendings and schedules" split the user asked for.
- The shared brand-management UI (previously duplicated inline in
  `page.tsx`) is now one component, `BrandEngine`
  (`apps/web/app/brand-engine.tsx`), used only by the per-brand page.
  `CONNECTION_LABEL`/`STATUS_LABEL` moved to `apps/web/app/labels.ts`
  so both files can share them.
- Default brainstorm count on the per-brand page is now 2, matching
  "Per day 2 reels" (the cron job already ran 2/brand/day — this just
  makes the manual "brainstorm now" button match).

No schema or backend changes were needed — every brand already ran
through the same isolated `BrandScopedRepository`/pipeline underneath;
this was purely a dashboard information-architecture fix to make that
per-brand isolation visible and navigable as brand count grows.

## Phase 3c — Real, free video rendering + UI/UX pass

The user asked for competitor-inspired reels with "free AI animated
videos" and a cleaner UI, after pointing at two GitHub repos
(`kaomei/stickman-video-director`, `heygen-com/hyperframes`) as
possible skills to install. Both were researched first (two parallel
web-fetch agents) rather than installed blind:

- **`heygen-com/hyperframes`** — genuinely official (GitHub
  domain-verified badge proving the org controls heygen.com). Its
  open-source core renders locally via headless Chrome + ffmpeg for
  free, but that needs an always-on server; Vercel's serverless
  functions can't host headless Chrome, which is the same constraint
  that blocked a real lemo-opuscar render earlier in this project
  (see Phase 1 above).
- **`kaomei/stickman-video-director`** — a real Claude Code skill
  (MIT), but not free or headless in practice: its "Code Engine" mode
  still needs a separate image-gen tool and TTS voice, and it's built
  to run inside an interactive, human-approved Claude Code session —
  not something a cron job can call unattended.

Neither fit an unattended render step. What was actually buildable for
genuinely $0 marginal cost, run unattended, inside Vercel's serverless
functions: **render the AI script-writer's own beat sheet
(HOOK/SETUP/TURN/ENDING/CTA) directly as an animated vertical
"text reel"**, using ffmpeg alone — no headless browser, no paid
video-gen API.

**`FfmpegVideoRenderer`** (`apps/api/src/render/ffmpeg-video-renderer.ts`)
replaces `MockVideoRenderer` in the real agent pipeline:
- Parses the script's beat sheet into timed caption cards (word-count
  based duration, 2.4–6s each, capped at 45s total); falls back to
  sentence-splitting for a script that doesn't follow the beat format.
- Burns captions in via ffmpeg's `subtitles` filter (libass), **not**
  `drawtext` — the static `ffmpeg-static` binary used for serverless
  doesn't ship `drawtext` at all (confirmed by listing its filters
  directly), but does ship `subtitles`/`ass`. A `.ass` subtitle file is
  generated in code with per-card fade-in/out and three styles (hook,
  caption, CTA/bottom bar for the brand handle).
- Fonts are bundled in the repo (`apps/api/assets/fonts`, DejaVu Sans —
  Bitstream Vera licensed, redistributable) and passed to the
  `subtitles` filter's `fontsdir` option, so rendering never depends on
  whatever fonts happen to exist on the machine running it.
- Background is a solid color picked deterministically from a hash of
  the brand's slug (same brand → same color, different brands differ).
- Verified for real in this sandbox: rendered an actual mp4 with the
  production `ffmpeg-static` binary (not just the sandbox's own
  ffmpeg), extracted frames, and visually confirmed legible captions —
  see evidence note below.

**Persistence across serverless invocations:** a render and a later
publish are two separate Vercel function calls with no shared disk, so
a local file path is useless. Provisioned a new Vercel Blob store
(`baza-content-assets`, public access) and connected it to the `web`
project — `BLOB_READ_WRITE_TOKEN` is now set automatically in all
three environments. `FfmpegVideoRenderer` uploads the finished mp4
there and returns its public URL when the token is present, falling
back to a local `output/` path otherwise (keeps local CLI/demo use
working unchanged). `ComposioYouTubePublisher` was updated to download
a URL asset to a throwaway temp file first, since Composio's upload
tool only reads local paths.

**Resilience:** `FallbackVideoRenderer` wraps the real renderer —
if it ever throws (a future malformed script, an ffmpeg edge case),
it logs loudly and falls back to the mock for that one item instead
of failing an entire brainstorm batch.

**Deployment-size scoping:** the ffmpeg binary is ~77MB. Next's
automatic file tracing doesn't discover it at all (it's referenced as
a plain string handed to a spawned process, and `@vercel/blob`'s own
files weren't picked up either from a conditional dynamic `import()`)
so both had to be added via `outputFileTracingIncludes` in
`next.config.mjs`, scoped to only the two routes that actually render
(`/api/cron/brainstorm`, `/brands/[slug]`) so the other three
functions don't carry 80MB they never use. Confirmed via the built
`.next/*/*.nft.json` trace files before deploying, not assumed.

**Competitor links, clarified, not "copied":** the moodboard's
competitor-links field already only ever reached the AI brainstorm
prompt as plain-text inspiration context — it was never live-scraped
and nothing was changed to make it scrape now. What changed is the UI
copy, explicit about why: the AI uses competitor links for style/topic
inspiration only, never reproduces or reposts their actual content.
Real competitor-content ingestion (pulling an actual competitor
channel's real video titles) stays deliberately out of scope — it
would need a dedicated Composio YouTube OAuth app first (the shared
one is already quota-constrained, see Phase 3 above) and raises real
IP/ToS questions a reel-generation feature shouldn't quietly take on.

**Dashboard UI/UX pass:** moodboard + brainstorm moved out of a bare
`<details>` into its own clearly-labeled card with a one-line
explanation of what it does and the competitor-inspiration caveat; a
pending item with a real (Blob-hosted) render now shows an inline
`<video controls>` preview so an approver can actually watch the reel
before approving, instead of a raw file-path string.

**Still open:** `ANTHROPIC_API_KEY` is still not set on Vercel, so
brainstorm/script-writing still fall back to deterministic mocks in
production — the real renderer works against whatever script text it
gets, mock or real, but the mock's generic beat-template text is not
real content. Audio is currently silent (no voiceover/music) — adding
either is a deliberate future step, not done here.

## Phase 3d — Fixed the real renderer in production + skill packs + AI Studio UI

Phase 3c's real renderer shipped broken in production despite working
in this sandbox against the same `ffmpeg-static` binary — two separate
bugs, found and fixed one at a time by deploying, reproducing against
the live dashboard with Playwright, and reading the actual error each
time rather than guessing:

1. First error: `ENOENT: no such file or directory, mkdir
   '/var/task/apps/web/output'`. This was `FallbackVideoRenderer`'s
   mock fallback failing — both `MockVideoRenderer` and
   `FfmpegVideoRenderer`'s local-path fallback defaulted to
   `process.cwd()/output`, which doesn't exist and can't be created on
   Vercel's read-only-outside-`/tmp` filesystem. It was masking
   whatever made the *real* renderer fail first. Fixed both to default
   under the OS temp dir instead, and made `FallbackVideoRenderer`
   preserve the primary error's message even if the fallback also
   fails, instead of only ever showing the fallback's.
2. With that masking gone, the real error surfaced: `spawn
   .../.next/server/chunks/ffmpeg ENOENT`. `ffmpeg-static` resolves
   its binary's path from `__dirname` at require time; webpack bundles
   it into `.next/server/chunks/` and rewrites `__dirname` to that
   fake build-output location instead of the real
   `node_modules/ffmpeg-static` path. Fixed by adding `ffmpeg-static`
   to `serverExternalPackages` in `next.config.mjs`, which keeps it
   `require()`'d at runtime with its real path intact (the file is
   still present there — `outputFileTracingIncludes` from Phase 3c
   already copies it in). Also chmod the resolved binary to `0o755` on
   every cold start defensively, since serverless packaging isn't
   guaranteed to preserve `node_modules`' executable bit. Verified
   live afterward: a real mp4 renders, uploads to Blob, and plays back
   in the dashboard — no more `.mp4.stub` mock fallback.

**Skill packs:** six one-click starting points (Kids & Nursery Rhymes,
Beauty & Jewelry, Comedy Shorts, Finance & Money Tips, Fitness &
Energy, Cozy Recipes), each a plain data object (`apps/api/src/skills/
skill-packs.ts`) with a tone, content pillars, and a `renderStyle` key.
Applying one (`applySkillPack` action) overwrites the brand's
moodboard tone/pillars and its `renderStyle` field — a starting point,
not a lock; the moodboard form underneath still edits freely after.
`renderStyle` was previously an accepted-but-unused parameter in
`FfmpegVideoRenderer` (`_renderStyle`); it now maps to a fixed accent
color (`STYLE_COLORS`), so picking a skill pack visibly changes the
rendered reel's look, not just the written tone.

**AI Studio UI:** the brand page's old "Moodboard & AI brainstorm"
card is now "🎬 AI Studio" — a skill-pack picker (cards, current pack
marked Active), a static pipeline visual (Skill pack → Idea → Script →
Render → Your approval), and three live stat tiles (waiting on you /
approved / published) pulled from the brand's actual content items.
The existing moodboard form moved into a collapsed "Fine-tune
manually" panel underneath — still there, just no longer the first
thing a brand owner sees. Verified live: applying a skill pack marks
it Active and updates the brand's render style, and a subsequent
brainstorm run produces real rendered videos visible inline.

## Phase 3e — Real voiceover, procedural music, and an animated background

The "text reel" renderer from Phase 3c/3d had no audio and a flat
solid-colour background. This phase adds all three things the AI
Studio was missing — voice, music, animation — while keeping the
render genuinely free (no paid TTS/API, no sourced/licensed audio or
footage):

**Real voiceover (`apps/api/src/render/speech.ts`):** `text2wav`
(MIT wrapper around espeak-ng compiled to WASM) synthesizes one WAV
clip per script card, entirely offline, no network call and no
per-video cost. (It embeds GPL-3.0-licensed espeak-ng engine/voice
data — a server-side-only runtime dependency, never distributed to
end users; the user chose this over cloud TTS or paid APIs to keep
rendering free.) The clips are concatenated (with a short silence gap
between cards) into one continuous voice track by parsing each WAV's
own `fmt`/`data` chunks and writing a fresh header — no ffmpeg
subprocess needed for this step. Each card's **real** synthesized
duration now drives its caption's on-screen start/end time, replacing
the old word-count-per-second guess, so burned-in captions stay in
sync with what's actually spoken. If the real voiceover runs longer
than the short-form budget (48s), caption cards (never the hook or
CTA) are dropped and the track re-synthesized until it fits.

Before writing any integration code, `text2wav`'s own source
(`lib/espeak-ng.js`) was read directly and found to mount its ~11MB
`espeak-ng-data` directory via `FS.mount(NODEFS, { root:
path.join(__dirname, "..") }, ...)` — the exact same `__dirname`-based
resolution that broke `ffmpeg-static` under webpack bundling in Phase
3d. `text2wav` was added to `serverExternalPackages` and
`outputFileTracingIncludes` (scoped to the same two routes as
`ffmpeg-static`) pre-emptively, so this feature doesn't repeat that
production bug. Verified after building `apps/web`: the two routes'
`.nft.json` trace files include all ~405 of `text2wav`'s files
(`espeak-ng.wasm`, every per-language dictionary), while every other
route only carries its 3 tiny manifest files — the heavy data stays
scoped to the routes that actually render video.

**Procedural music bed:** three `sine` lavfi sources (a simple
three-note chord, `STYLE_CHORDS` picked per skill pack so a brand's
music mood roughly matches its tone) mixed together, faded in/out, and
played quietly under the voice track via `amix`/`volume` — no sourced
or licensed audio file, so no royalty-free library needed and no
licensing risk.

**Animated background:** the flat `color=` source is replaced with
ffmpeg's `gradients` lavfi filter (an animated multi-colour gradient,
using the skill pack's accent colour plus a darkened second colour)
chained into `zoompan` for a slow Ken Burns-style zoom — both verified
directly against the production `ffmpeg-static` binary's `-filters`
list before use.

All three were prototyped and inspected frame-by-frame/waveform in the
sandbox — real synthesized speech, a chord pad, and a zooming gradient
muxed together into one mp4 with burned-in synced captions — before
touching `ffmpeg-video-renderer.ts`, then verified again end-to-end
through the actual `FfmpegVideoRenderer` class with a 5-beat script,
producing a real 15-second narrated, scored, animated mp4 (confirmed
via `ffprobe`/`volumedetect`, not just "it didn't throw").

**Production bug found and fixed while verifying live:** the first
deploy rendered real audio and the animated background correctly, but
every caption was invisible — no error, no crash, just blank. A
temporary diagnostic throw (same technique as Phase 3d) showed why:
`FONTS_DIR` was computed from `import.meta.url`
(`dirname(fileURLToPath(import.meta.url))`), which on Vercel bakes in
the *build container's* absolute path (`/vercel/path0/...`) into the
compiled output — a path that doesn't exist at runtime, where the
deployed function's real root is `/var/task/...`. libass found no
fonts at that nonexistent path and silently drew no glyphs instead of
erroring. This was a **pre-existing bug**, not something this phase
introduced — captions had likely been invisible in production since
Phase 3c; nothing before this had specifically checked caption
legibility (only that rendering succeeded and wasn't the mock
fallback). Fixed by resolving `FONTS_DIR` from `process.cwd()` first
(confirmed directly in production: `/var/task/apps/api/assets/fonts`
exists and holds both font files), keeping the `import.meta.url`-based
path as a fallback for plain `tsx`/CLI use where it's actually
correct. Verified live afterward: captions, animated background, real
speech, and music bed all render correctly together in one real,
downloaded-and-inspected production mp4.

## Phase 3f — Opt-in AI backgrounds + brand-supplied video from Google Drive

Two more per-brand, opt-in background sources, both slotted into the
same priority chain in `ffmpeg-video-renderer.ts` ahead of the
Phase 3e gradient fallback, and both best-effort (any failure returns
null and falls through — a flaky call never fails a render):

**AI-generated background art (`gemini-image-background.ts`):**
`Brand.useAiBackground`, off by default since it costs real money
(~$0.03/image) unlike the free Pixabay path it replaces when enabled.
Uses Composio's `gemini` toolkit (`GEMINI_GENERATE_IMAGE`) — no new API
key, billed to the project's existing Composio wallet.

**Brand-supplied video from Google Drive (`drive-source.ts`):** the
brand connects a Google Drive account (GOOGLE_DRIVE joins
YouTube/Instagram/Facebook/TikTok as a fifth `ConnectablePlatform` —
same generic Composio OAuth connect/disconnect flow, reused as-is
rather than duplicated) and sets `Brand.driveFolderId` to one Drive
folder. An hourly cron (`/api/cron/drive-sync`) lists that folder's
video files and queues new ones (`DriveSourceClip`, FIFO); the render
step claims the oldest queued clip and downloads it, and — when
present — it outranks even the AI image, since it's the brand's own
footage, not generated. This is the mapping the user chose for "auto-
post different concepts to different YouTube accounts from a Drive
folder": **one Drive subfolder per brand/channel**, not a shared folder
round-robined across brands — each brand already brainstorms its own
AI-written concept/script/narration/captions independently (nothing
new there), this just lets a brand supply the visual instead of
Pixabay/Gemini generating one.

Also fixed in passing: the brainstorm cron (`/api/cron/brainstorm`)
was constructing its pipeline without passing `useAiBackground` (or
now `driveFolderId`) at all — cron-triggered renders were silently
ignoring both opt-ins regardless of what the brand had configured,
always falling back to Pixabay/gradient. Only the dashboard's manual
"Render" button was passing it correctly.

**Render time budget raised:** the user upgraded Vercel to Pro this
phase (confirmed via `VERCEL_GET_TEAM` before relying on it), which
raises the function timeout ceiling from Hobby's 60s to up to 300s.
The render route's `maxDuration` and the ffmpeg subprocess's own
timeout were both raised (60s→180s route, 55s→150s ffmpeg) to give the
new Drive-clip download step real headroom alongside TTS synthesis and
encoding, rather than tightening an already-tight Hobby-era budget
further.

## Drive Library music bug fix + FreeCut manual editor + Drive backups (2026-12-05)

**Fixed a real production bug:** `ContentItem.musicAdded` was coming
back `false` for every Drive Library item ingested through the hourly
`/api/cron/drive-sync` cron, even though the identical manual "Sync
Drive now" path worked fine. Root cause: `next.config.mjs`'s
`outputFileTracingIncludes` map had an entry for the render route but
not for the drive-sync cron route, so that function's deployed bundle
had no `ffmpeg-static` binary or `apps/api/assets/fonts` on disk.
`polishDriveClip`'s own best-effort try/catch silently swallowed the
resulting `ENOENT` and fell back to the original clip — no crash, no
log noise, just music/hook text quietly never applying. Fixed in
`d12a5cf` by adding the missing route entry; confirmed live by
checking a fresh post-deploy cron tick produced `musicAdded: true` via
a direct Supabase query. Of the Lifestyle brand's 33 pending items at
diagnosis time: 25 predate the music/hook feature entirely (`null`,
not a bug), 7 were real bug victims (`false`, fixable by regenerating
now that it's fixed), and the rest were already correct.

**FreeCut vendored as a manual "Edit in Studio" escape hatch for Human
Studio** (`e9f2794`, `01a4971`). User asked to install
`github.com/walterlow/freecut` as a "CapCut inspired" editor — flagged
honestly before building that FreeCut is actually a professional NLE
(its own `PRODUCT.md` names CapCut as an anti-reference) and is
browser-only (WebGPU/WebCodecs), with no server/headless mode this
pipeline could call automatically. User confirmed the simplest
integration: a per-item link into the editor, not pipeline automation.
Implementation: FreeCut's source vendored into
`tools/freecut-editor/`, deployed as its own Vercel project
(`freecut-editor.vercel.app`) rather than a subpath of the main app,
since its `vercel.json` sets strict COOP/COEP headers app-wide that
would otherwise risk breaking Stripe Checkout/OAuth popups elsewhere.
Every pending Drive Library item now has an "✂️ Edit in Studio ↗" link
plus an "⬆️ Upload edited clip" control
(`apps/web/app/edit-in-studio.tsx`): download the clip, edit by hand,
export, upload the result back. The upload goes straight from the
browser to Blob storage (`api/drive-library/upload/route.ts`, using
`@vercel/blob/client`'s `handleUpload`) to avoid Vercel's ~4.5MB
serverless request body limit, then `attachEditedDriveClip` (a plain
function call, not a `<form>` action) swaps `ContentItem.assetPath` to
the uploaded URL. Live-verified via Playwright: link and upload
control both render correctly on the production Lifestyle brand page.

**Daily backup to a second Google Drive account** (`bazagemss@gmail.com`,
separate from the user's own account): a dedicated Composio Google
Drive connection (alias `bazagemss-backup`) backs up to a
`32. AI YouTube Agency` folder, with `Project Docs`, `Database
Snapshots`, `Code Backups`, and `Screenshots` subfolders, run daily via
a scheduled task so a day is never missed. No secrets (passwords, API
keys, tokens) are ever included in any backup — the database snapshot
excludes `Account.passwordHash`/`AdminUser.passwordHash` and any
credential-bearing columns.

## In-page clip editor + music library (2026-12-05)

**Why:** the owner didn't want to publish the procedural chord-pad "music"
on Human Studio drafts and asked for a CapCut-style editor in the approval
card: the AI drafts, a human puts real music on it, then approves.
CapCut's own audio library can't be embedded (it's licensed for use inside
CapCut/TikTok only and has no API), so the library here is the business's
own uploads.

**What shipped**

- `apps/web/app/clip-editor.tsx` — full-screen, phone-style editor opened
  from a pending Drive Library item ("🎬 Edit video — music, text, trim"):
  preview of the original clip with the text drawn live over it, timeline
  thumbnail strip with drag handles for trim, "Mute clip audio", an audio
  row and a text row, and a Trim / Audio / Text toolbar. Only tools that
  really change the saved video are present. The chosen song plays in sync
  with the preview. Nothing renders until **Save**.
- Music library: `MusicTrack` (per **Account**, shared across that
  account's brands). Upload goes browser → Blob via
  `api/music/upload` (token only issued for `music/<accountId>/…`);
  `registerMusicTrack` refuses any URL outside that folder, and every
  lookup filters by the requesting account. MP3/M4A/WAV, or a video whose
  sound should be used.
- `saveClipEdit` (actions.ts) — re-renders from `rawAssetPath` with the
  editor's trim, text (position / size / first 4s or whole video), the
  chosen track, music volume, clip-sound volume and song start offset.
  PENDING_APPROVAL items only, status never changes — approval is still
  the separate human step. Strict: a failed render changes nothing and
  shows an error (ingestion's polish stays best-effort).
- `ContentItem.editorState` — last saved editor settings (JSON) so
  reopening continues where the person left off; the card badge names the
  song.
- `polishDriveClip` gained an `options` argument (real music file, both
  volumes, text placement, `strict`). Existing callers are unchanged.

**Behaviour changes to know about**

- New Human Studio drafts no longer get the chord-pad bed mixed in at
  ingestion — they keep the clip's own sound, and music is added by hand in
  the editor. (The old "Music mood" picker under "Make changes before you
  decide" still exists.)
- **Bug fix:** burned-in text was sized against libass's default 384x288
  canvas, so on a 1080x1920 phone clip it rendered ~300px tall and ran off
  both sides of the frame. The ASS file now declares the clip's real frame
  size (rotation-aware) and sizes/wraps text against it.

**Schema (applied to Supabase via SQL, additive):** `MusicTrack` table,
`ContentItem.editorState` column.

**Not done / caveats**

- No stock music library yet — uploads only. Rights to uploaded music are
  the uploader's responsibility; the editor says so.
- iPhone browsers ignore per-element volume, so the preview there plays
  song and clip at full volume (mute works); the saved video uses the set
  levels. The editor shows a note when that applies.
- Renders are capped at 48s, same as before.
- Output is now capped at 1080 on the shorter side (never upscaled). The
  first live save, on a 2160x2160 clip, took 102s — at the edge of the
  100s ffmpeg timeout; at 1080 the encode is about a quarter of the work.
- Verified live: editor opens on a real pending clip, the library loads,
  upload permission is issued, and a no-music save re-rendered correctly
  with the text fix. NOT verified live: the file upload itself and a save
  with a song — the test sandbox's network blocks the storage host
  (vercel.com). The music mix was tested locally with the same ffmpeg
  build.

## Publishing fix: nothing was reaching YouTube (2026-12-06)

**Symptom:** every Publish (manual and scheduled) ended as FAILED; four
items across gem-boutique and lifestyle, and `PublishLog` was empty — no
video had ever gone out from the site.

**Cause:** `ComposioYouTubePublisher` gave the upload tool a local file
`path` and relied on the SDK to stage the file. In `@composio/core` 0.31
that automatic staging is off unless the client is created with
`dangerouslyAllowAutoUploadDownloadFiles`, so the request went out without
the staged-file key and was rejected up front:
`Following fields are missing: {'videoFile.s3key'}`. Not an account or
login problem — both brands' YouTube connections were CONNECTED.

**Fix:** stage the file explicitly with `composio.files.upload()` and pass
`{ name, mimetype, s3key }` (the tool's live schema, re-checked today).

**Also in this change**

- Titles are made to fit YouTube's limit (100 chars, no angle brackets)
  instead of failing the upload; the full topic stays in the description.
- The follow-up `videos?part=status` call now restates the privacy chosen
  at upload, since that call replaces the whole status part.
- **Try publishing again** on a FAILED card (`retryPublish`): only for an
  item with an APPROVED decision on record that has not already gone out
  on its platform; resends the approved asset as-is.
- **Cancel — back to review** on an APPROVED card
  (`ApprovalService.withdraw`): returns it to PENDING_APPROVAL and clears
  the schedule. Before this an approved/scheduled item could only be
  published.
- publish-scheduled cron: 60s → 180s.

**Not verified end to end:** an actual upload. That means posting to the
live channels, which needs the owner's go-ahead. Checked instead: the
tool's live input schema, the SDK's own documentation of the staging
route, the same staged-descriptor shape already working for the Drive
backups, and a clean production build.

**Unchanged, worth knowing:** a manual or scheduled Publish uploads as
**Private** on YouTube (only Auto Post goes Public). Instagram/Facebook
publishers pass a URL, not a file, so they were not affected by this bug.

### Follow-up the same day: first real upload, and Public by default

The owner approved one real test. Retrying "Purple oval gemstone ring"
reached YouTube (video `i5V0MI9hQbM`, Private, 15s end to end) — the
staging fix works. It also exposed a second bug: the tool returns the id
at `data.video.id`, the code read `data.id`, so a successful upload was
recorded as FAILED. That one item's record was corrected by hand
(PUBLISHED + PublishLog row) so it cannot be sent twice.

- Video id is read from `data.video.id` (flatter shapes kept as fallbacks).
- After the upload succeeds nothing surfaces as a plain failure any more:
  the audience/status call is tried twice; if it still fails on a general
  item the publish stands with a note on the trail, and on a kids item it
  raises `UploadedButIncompleteError`, which records the video's URL and a
  PublishLog row — so "Try publishing again" is replaced by a link and a
  duplicate upload is impossible.
- **Publishes from the site are now Public** (owner's decision): manual
  Publish, retry, and scheduled publishes. Exception: a scheduled item
  whose approval predates the switch (`PUBLIC_SINCE` in the
  publish-scheduled cron) still uploads Private, since it was approved
  under that rule.
- Still not exercised live: the `videos?part=status` follow-up call (the
  test upload stopped before it). It can no longer fail a publish.

## Brand management on the home page; Human Studio first (2026-12-06)

- Home page column order is now Human Studio → Ai Studio → Auto Post
  (same order in the "Add a brand" choices), so on a phone Human Studio
  is what shows first.
- Every brand card has a "Rename · Edit · Delete" row: an inline rename
  (`renameBrand`, name only — slug/URL and connected accounts unchanged),
  a link that opens the brand's full settings form already expanded
  (`/brands/<slug>?manage=1#manage`), and delete with the same
  type-the-slug confirmation as before.
- The brand page's settings toggle is now a visible button
  ("Rename / edit / delete this brand") instead of small grey text.
- Deleting a brand now returns to the brand list.

## Neon theme + dashboard (2026-12-06)

Owner's brief: a reference image of dark, neon-edged app screens — "look
and feel like these, show a dashboard too, should look very expensive".

- **Theme** (`globals.css`): one always-dark theme. Tokens at the top of
  the file (deep navy canvas, mint / violet / magenta accents), and a
  "Neon theme" section near the end for what tokens can't express: fixed
  colour wash + fine grid behind the page, glass panels, a lit gradient
  edge with bloom on brand cards / studio cards / dashboard cards,
  gradient buttons, focus rings. The clip editor keeps its own look
  (`.ce-root` resets the new button glow).
- **Fonts**: Inter + Space Grotesk are now actually loaded (`layout.tsx`);
  the CSS had always named them but nothing fetched them.
- **Dashboard** (`dashboard.tsx`, `dashboard-charts.tsx`,
  `dashboard-types.ts`) at the top of the Brands page, above Human Studio:
  four headline tiles (waiting for approval, scheduled, published, failed),
  a 14-day drafted/published column chart, a "where every video stands"
  segmented bar, and a per-brand breakdown. Hover/focus readouts on the
  charts, a "View as table" under each, and it is computed only from the
  requesting account's own rows.
- Chart colours: the two activity series pass the dataviz palette
  validator on the dark surface; stage colours are the fixed
  good / warning / critical set, ordered so green and red never touch.
  A donut was deliberately not used — a segmented bar reads the same split
  more accurately.

## Studio pass + 20-per-brand Drive limit + reject removes from Drive (2026-12-06)

Owner's brief: "make it wow", limit each brand to 20 Drive clips, and a
reject must reject the clip, delete it from the Drive folder and load
another one in its place.

**Drive limit and reject**

- `DRIVE_PULL_LIMIT = 20` (`render/drive-source.ts`). A Human Studio brand
  never has more than 20 clips waiting for approval, and the Drive queue
  never holds more than 20 files. Existing clips above the limit are not
  deleted — the page shows 20 and holds the rest back.
- `pipeline/drive-top-up.ts` is the one place the review queue is filled
  (`topUpDriveLibrary`): hourly check, "Pull from Drive" button, and the
  refill after a reject all go through it. Each clip takes 30–60 s to
  prepare, so a pull is time-budgeted and loads a few per call.
- Folder listing now pages through the whole folder (it used to see only
  the first 25 files) and skips files already pulled.
- Claiming the next queued clip is atomic, so two pulls running together
  cannot draft the same file twice.
- Reject on a Human Studio clip (`decideApproval`): the decision is saved
  first, then — after the response — the original file is moved to Google
  Drive's trash (`GOOGLEDRIVE_TRASH_FILE`, restorable for 30 days), the
  source row is marked `REJECTED`, and one replacement clip is loaded.
  The outcome is written on the item's "Who did what" trail. It only ever
  touches a file the same brand pulled, and it never blocks or undoes the
  reject if Drive refuses.
- Auto Post is unchanged apart from the 20-file queue limit.

**Design**

- New shared pieces: `icons.tsx` (one line-icon set, platform marks, a
  per-brand avatar colour), `ui.tsx` (`SubmitButton` with a busy state,
  `AutoRefresh`), `site-nav.tsx` (sticky glass top bar with section links).
- Home page: headline with a one-sentence summary and a "Next up" card
  that goes straight to the brand with the most waiting; dashboard tiles
  with icon badges; redesigned brand cards (avatar, stats, stage bar,
  platforms, "N/20 loaded").
- Brand page: review queue moved to the top, then Studio, Accounts,
  History, Settings. Each clip is a two-column card — the video on the
  left, caption and the approve / reject panel on the right — with a
  20-slot meter above the queue and a placeholder card while a
  replacement clip loads. Emoji replaced with icons throughout.
- Phone layout checked at 390px: no sideways scroll, cards stack.

Not testable from the sandbox: the real Drive trash call (no Drive
connection here). It was exercised on sample data up to the Drive call;
the first real reject is the live proof, and its trail entry says
"Removed from your Drive folder" or "Could not remove…".

### Correction the same day: a reject never touches Drive

Owner's follow-up: "reject from the app, don't delete anything from the
drive". The Drive trash step was removed entirely — `trashDriveFile` and
the `GOOGLEDRIVE_TRASH_FILE` call no longer exist anywhere in the code.
A reject now only removes the clip from the app: the source row is marked
`REJECTED` so the same file is never loaded again, the trail says
"Rejected in the app only", and one replacement clip is loaded. Nothing in
this app deletes, moves or trashes anything in the owner's Drive. The
earlier bullet above describing the trash step is superseded by this.

## AI generated video — Phase 0 (2026-12-08)

Owner's brief: add AI video generation to AI Studio (pointing at
Open-Generative-AI and Freefield), make videos without a Drive link, and
keep the approval step before anything posts.

**What was chosen and why**

- Open-Generative-AI is a full desktop/web app in front of a paid service
  (MuAPI), not a library, so nothing of it is installed. The app talks to
  the same HTTP API directly — `render/ai-video-clip.ts`.
- Freefield needs a rented 24 GB+ graphics card running all the time. It
  cannot run on the hosting this site uses, so it is not integrated.
- Clips are made inside AI Studio and go straight to the review queue.
  No Drive round trip: that would add a second place for things to fail
  and nothing the owner asked for depends on it.

**How it works**

- Opt-in per brand: `Brand.useAiVideo` (default off), switched from the
  new "AI generated video" card in the Studio section (`setAiVideo`). The
  card reads "Not set up" until `MUAPI_API_KEY` exists on the site.
- In `pipeline.render`, when the brand has it on and no Drive clip was
  used, one short vertical clip is requested and used as the picture. The
  normal renderer still adds the voice, captions and music. A brand's own
  Drive clip always wins over an AI clip.
- Only six named models can ever be called (`ALLOWED_MODELS`); the
  service's unfiltered variants are not on the list and no setting can
  select them. Made-for-kids brands get a child-safe animation prompt.
- The wait is capped at 90 s. If the clip is not ready, the video is
  rendered on the usual background, the request id is kept on the item
  (`ContentItem.aiVideoRequestId`) and "Use the AI clip" appears on the
  item in the review queue (`useAiClip`) — the clip is collected, never
  paid for twice.
- Every generation writes a cost line on the item's "Who did what" trail.
- Any failure falls back to the normal background; a render never fails
  because of this.
- The approval gate is untouched. Nothing posts without a human approval.

Optional settings: `MUAPI_VIDEO_MODEL` (one of the six),
`MUAPI_VIDEO_SECONDS` (4–15, default 8).

**Tested / not tested**

- Tested end to end against a stand-in service on this machine: on, off,
  kids brand, slow clip (falls back and is collected later), existing
  request (no second charge), no key (no calls).
- NOT tested: the real MuAPI service. No key exists yet, so no real clip
  has been generated and the price per clip is not known.

**Database**: two additive columns applied to production before the
deploy — `Brand.useAiVideo`, `ContentItem.aiVideoRequestId`.

**Connected accounts**: an unfinished connection now reads "not
finished" with a line explaining it, and a note says Instagram only
connects a Business or Creator account (the most likely reason for
Instagram's "the link you followed may be broken" page — not confirmed,
since that page appears on Instagram's side after sign-in).

## Human Studio niche check + AI caption box (2026-12-08)

**Niche check (Human Studio)**

- Every new Drive clip is looked at by the caption writer before it is
  drafted. The same call that writes the caption also answers whether the
  clip fits the brand's niche (`fitsNiche`, `nicheReason`).
- The check is lenient: a clip is only set aside when it is clearly about
  something else. If the AI is unsure, or could not see any frames, the
  clip is loaded as before.
- A set-aside clip gets `DriveSourceClip.status = 'OFF_TOPIC'` with the
  reason in `skipReason`. Nothing is drafted for it. Nothing in the
  owner's Drive is changed, moved or deleted.
- The brand page lists set-aside clips under "Not on topic" with the
  reason and a "Bring it in anyway" button (`includeOffTopicClip`). That
  puts the clip back at the front of the queue with `forceInclude = true`,
  so the check is skipped for it once.
- One pull sets aside at most 8 clips (`MAX_SET_ASIDE_PER_PULL`), so a
  folder full of unrelated clips cannot use up the whole run.
- Clips that were already waiting for approval were not re-checked.

**AI caption box (every video waiting for approval, all studios)**

- Each card now shows the caption that will be posted, with "Edit
  caption". Inside: a box for the owner's own words + "Regenerate
  caption" (`regenerateCaption` → `rewriteCaption`), and a second box to
  write the final caption by hand (`saveCaption`).
- The rewriter keeps the owner's facts and does not add any of its own.
  Made-for-kids brands get the child-safety rules. Both actions check
  brand ownership and only work while the item is waiting for approval.
- Each change is written on the item's "Who did what" trail.

**The approved caption is now what gets posted**

- Before this change the caption on the card was not sent to the
  platforms: YouTube's description was "title — brand", Instagram's
  caption and Facebook's description were the title only.
- Now the approved caption is posted as the YouTube description, the
  Instagram caption and the Facebook description (`postText`), in every
  mode including Auto Post. If there is no caption, the title is used as
  before. The YouTube title is unchanged.

**Tested / not tested**

- Tested on this machine: off-topic clip set aside with its reason and
  nothing drafted; "Bring it in anyway" loads it once and is limited to
  the owner's brand; caption rewrite, hand save, refusal and error paths;
  the page on desktop and phone.
- NOT tested: the real AI's judgement of a real clip and the real AI
  caption rewrite (no AI key on this machine — stand-ins were used), and
  real posts carrying the new caption (nothing was published).

**Database**: two additive columns applied to production before the
deploy — `DriveSourceClip.skipReason`, `DriveSourceClip.forceInclude`.

## Connecting Instagram / Facebook (2026-12-08)

**Cause of "The profile that you're looking for doesn't exist"**: the
connection service's sign-in page has a "Connect Account" button. On an
iPhone with the Instagram app installed, tapping it hands the sign-in link
to the app, which cannot open it. The service's direct route (no page, no
button) was retired for managed sign-ins in 2026, so the button cannot be
removed from this side.

**What changed**

- `socialConnectionService.refreshPending(brandId)`: every time a brand
  page opens, unfinished sign-ins are re-checked with the connection
  service, so a sign-in finished on another device or browser shows as
  connected. Only ever moves "not finished" to connected or failed.
- "Sign-in link" button next to Connect (`/api/connections/start?mode=link`):
  shows the sign-in link on the brand page with a Copy button, to open on
  a computer or send to whoever runs the account. Works ~10 minutes.
- After sign-in the browser returns to the brand's own page with a clear
  result instead of the dashboard. A sign-in finished in a browser that is
  not signed in to the business lands on a public "Sign-in finished" page
  (`/connected`) that reads and changes nothing.
- A sign-in still being processed is no longer marked as failed.
- The accounts section explains the iPhone problem and the three ways
  that work.

**Not tested**: a real Instagram or Facebook sign-in from start to finish
(no brand has completed one yet, and sign-ins to the owner's accounts are
never done from here).

## Facebook: one sign-in for the business, a Page per brand (2026-12-08)

- New table `AccountConnection`: a sign-in that belongs to the whole
  business. Facebook uses it (`SHARED_LOGIN_PLATFORMS`). YouTube,
  Instagram, Google Drive and TikTok stay one sign-in per brand.
- `Brand.facebookPageId` / `facebookPageName`: the Page a brand posts to.
- Pressing Connect on Facebook from any brand signs the business in once.
  Every brand in that business then shows "choose a Page" with a list of
  the Pages that sign-in manages (`listFacebookPages`), and the owner
  picks one per brand (`setFacebookPage`). A Page that is not on the
  business's own list is refused.
- A brand is only "connected" to Facebook once it has a Page; posts go to
  that Page (`ComposioFacebookPublisher` `pageId`).
- Signing in again (to add more Pages) keeps every brand working until
  the new sign-in is confirmed. "Remove Page from this brand" affects one
  brand; "Sign out of Facebook (all brands)" affects the business.
- The Page list is always asked for without the Pages' access tokens
  (they are part of Facebook's default answer and used to be fetched and
  could end up in an error message).

**Instagram cannot ride on the Facebook sign-in.** Checked on a real
Facebook sign-in: it grants Page permissions only, none of the Instagram
posting permissions. Each Instagram account still needs its own sign-in.

**Tested**: 7 tests against a real local database with a stand-in sign-in
service (shared sign-in, Page list, Page choice, refusal of foreign and
view-only Pages, post goes to the chosen Page, re-sign-in, sign-out,
business isolation, Instagram unchanged), and the picker on desktop and
phone with a made-up Page list.
**Not tested**: a real Facebook sign-in through the site, and a real post
to a Page.

**Database**: `AccountConnection` table (row level security on) and two
`Brand` columns, applied to production before the deploy.

## Story / Post / Reel choice + the timing agent (2026-12-08)

**Asked for:** per video, choose whether it goes to Story, Post or Reel on Instagram and Facebook; and an agent that researches the best time to post from the account's own numbers and re-times scheduled videos — even ones scheduled by hand at a bad time — keeping 3–4 hours between them.

**Where a video goes**
- `ContentItem.placements` (JSON `REEL` / `POST` / `STORY`), chosen with tick boxes on the approval card; `Brand.defaultPlacements` is the starting choice per platform and what Auto Post uses. Shared rules live in `packages/shared` (`PLACEMENT_OPTIONS`, `resolvePlacements`, `publishUnits`).
- Instagram: every video is a Reel. *Reel* = Reels tab only (`share_to_feed: false`), *Post* = also on the profile grid and in the feed (`share_to_feed: true`), *Story* = a `STORIES` container (no caption). Reel + Post is one upload.
- Facebook: *Post* = `FACEBOOK_CREATE_VIDEO_POST`, *Reel* = `FACEBOOK_PUBLISH_PAGE_REEL`. *Story* = Page video Story (added 2026-12-16, see below; before that it was greyed out because the connection service has a photo-Story tool only).
- `PublishLog.placement` records each one. If the Reel goes out and the Story fails, the card says what is out and what is not, and "Send the Story again" sends only the Story.

**Timing agent** (`apps/api/src/schedule/`)
- *Research* (`/api/cron/best-time`, daily 21:17 UTC, and "Research now"): a score for every hour of the week on the audience's clock, stored per brand + platform in `BestTimeProfile`. Starts from published studies (Buffer, Sprout Social, SocialPilot — cited in `best-time-prior.ts`), is bent by the account's own numbers when it has them (Instagram followers' online hours; how the account's own posts did by hour on Instagram, Facebook, YouTube — all read-only), then an AI pass may nudge hours for what the brand is and writes the plain-words summary. The AI can only scale an hour by 0.6–1.4 and every value it returns is checked.
- *Re-timing* (`optimizeBrand`, run the moment a video is approved with a time, and by the publish cron): a time that is already strong and free is left alone; otherwise the video moves to the strongest free hour of the day that was picked, at least `Brand.minPostGapHours` (default 3) from every other post on that account, spilling to the next day when the day is full. Each video is placed once. It only changes *when* an approved video goes out — the approval gate is untouched.
- Owner's controls: "Keep exactly this time" on the approval card, "Use my time instead" on a moved video, and per brand: agent on/off, audience time zone (default Sri Lanka — an assumption, change per brand), gap between posts.

**Tested locally (11 tests, stand-ins for the platforms):** ten videos scheduled at 3am end up at strong hours 3 hours apart over three days; a strong free time is kept; pinned times are respected; Reel / Post / Story are sent the right way; a failed Story is retried alone and the Reel is never sent twice; the brand default applies; YouTube publishing is unchanged.

**Not proven yet:** no Instagram or Facebook account is connected on the site, so no real Story / Reel has been posted through this, and no account has given numbers of its own — every brand's times rest on published research until one does (Instagram also needs 100+ followers before it shares follower hours). The shape of Instagram's follower-hours answer and of YouTube's video list is written from their documentation, not from a real answer. The AI pass has not been seen running on the live site.

## Brand page reorganised: five tabs, lists, a schedule, quick look (2026-12-08)

**Asked for:** install three GitHub projects and use them to make the engine "very organized and very easy to use".

**What each project turned out to be, and what was done with it**
- `nextlevelbuilder/ui-ux-pro-max-skill` (MIT) — a real design skill. Installed at `.claude/skills/ui-ux-pro-max/` (its scripts are local-only: no network, no shell). Its recommendation for this kind of product — an *app shell*: navigation, a status strip, a filterable list, a detail panel — is the layout now used. Its colour suggestion (rose on pink) was **not** taken; the existing dark look stays.
- `adrianhajdin/project_modern_ui_ux_gpt3` — not a skill: a tutorial landing page, with **no licence**. Nothing was copied from it. The site already shares its feel (dark navy, gradient accents).
- `ramonszo/zuck.js` (MIT) — an Instagram-Stories-style viewer. Used for the new **Quick look** row. Its minified build is served from `apps/web/public/vendor/` (the copy on npm's main entry is a development build) and loaded only on brand pages; the npm package supplies the stylesheet.

**The brand page** was one page 29,900px tall on a phone with nine videos waiting (51,000px on the live Maison Dor page). It is now five tabs — about 3,200px on the same data:
- **Review** — the queue as a list of rows; one opens at a time with its full card.
- **Schedule** — the next seven days at a glance, then every approved video day by day on the audience's clock (time, platform, Reel / Post / Story, "moved by the timing agent", "pinned"), then the posting plan and best times.
- **Studio** — making videos; scripts waiting to render; add a topic by hand.
- **History** — published / needs attention / rejected, with a filter.
- **Setup** — connected accounts and brand settings.

**How the tabs work** (`apps/web/app/brand-tabs.tsx`): the address-bar hash picks the tab, so every existing link still lands — `#timing`, `#accounts`, `#manage`, `#item-<id>` open the tab that holds them, open any fold around them and scroll to them. A small script picks the tab before first paint. On a phone the tabs are a thumb bar at the bottom. Found while testing: a save re-renders the page and Next.js drops the `#…` from the redirect, so the tab is also remembered in memory for the life of the page load — a save keeps you on the tab you were on.

**Quick look** (`stories-row.tsx`, `story-groups.ts`): bubbles for Waiting / Scheduled / Published; tap to watch those videos full-screen one after another. View-only — the button in the viewer opens that video's card; approving stays on the card. Text handed to the viewer is escaped and only http(s) video addresses are passed.

**Tested locally (production build, made-up data, stand-in publishers), phone and desktop:** every tab opens from its link; deep links to a video, `#timing`, `#manage`, `?manage=1`; one row open at a time; history filter; the viewer plays and its button lands on the right card; approve, reject, "Use my time instead", "Publish now" and "Save posting plan" all work and leave you on the same tab; no sideways scroll; no page errors.

**Known, not changed:** after an action that has no message of its own (publish, reject), an older message can stay at the top of the page until the next one.

**Live check after deploy (commit `29247ca`, look-only, phone and desktop):** all four brand pages open on Review with the tabs in place (bottom bar on the phone, top bar on desktop); `#timing`, `#accounts` and `#manage` open the right tab; the quick-look viewer plays a real stored video; no sideways scroll; no page errors. Maison Dor on a phone went from 51,564px to 3,935px on Review. Not pressed on the live site: approve, reject, publish, save — those were tested on the local copy only.

## Two round-the-clock agents: timing by account, and a strict niche gate (2026-12-08)

**Asked for:** research each account's best time to post and schedule to it automatically — "not just general good posting time"; debate general research against the exact account's numbers; an agent on it 24/7. And a second agent on the connected Drive that pulls in only videos matching the niche set for each brand, under Human Studio.

**What the live data showed first (read-only queries):** all 9 brands had the timing agent switched on, yet **no best-time research had ever been stored** — the daily job had not fired since it shipped, so every schedule so far rested on the general table. And the niche check had **set nothing aside, ever**: "Travels" (baza-boutique) had 20 gemstone clips waiting for approval, and "Super Cars and luxury life video" (gem-boutique) was mostly gemstone clips. The old check was a side question to the caption writer, whose job is to find a way to caption whatever it is given.

### Timing agent (`apps/api/src/schedule/`)
- **Runs every hour** (`/api/cron/best-time`, `17 * * * *`; was once a day). Each round: measures the videos this app published 24–72 hours ago (`result-tracker.ts` → `PostMeasurement`, so every video is read at the same age instead of comparing a week-old video with yesterday's); re-reads any account not read for 5 hours; re-rules only when the evidence changed (a fingerprint, `evidenceKey`); places and re-places scheduled videos; leaves a note (`AgentRun`).
- **The two sides are kept apart** (`evidence.ts`, plain arithmetic, no AI): the *general* grid from published research, and the *account* grid from that account's own posts — each post scored against its neighbours in time (so a growing channel does not make recent hours look better), then split into an hour effect and a weekday effect with shrinkage. The account's weight grows with how many posts it has **and how many different hours it has actually tried**: 40 posts all at 18:00 say almost nothing about 21:00, and get a low weight.
- **The debate** (`best-time-debate.ts`): the model is given both sides and must write the case for each and a verdict, and choose the account's share of the decision — but only **inside a band the arithmetic allows** (it cannot hand the decision to an account with six posts). Stored and shown on the page: general case, account case, verdict, confidence, share, hours tried, who ruled. With no model answer, the same fields are written from the numbers.
- **Fair testing** (`schedule-planner.ts`, rule 5): among free hours within 90% of the day's best, the least-tried one wins. Without this the agent would schedule every video at the same hour and never learn whether another is better.
- Model: `claude-fable-5-2`, falling back to `claude-sonnet-5-5` (`common/ai/claude.ts`; env `TIMING_AGENT_MODEL`). It is asked only when an account's evidence changes — not every hour.

### Niche agent (`apps/api/src/agents/`) — Human Studio only
- **Runs every 15 minutes** (`/api/cron/niche-agent`, `7,22,37,52 * * * *`). Each round, per brand: (1) checks clips already waiting for approval that were never checked, and **flags** the ones that do not belong; (2) lists the Drive folder for new files and looks at every queued clip *before* it is loaded — a match stays in line, first to load; anything else goes to "Not on topic"; each clip set aside frees a place, so it reaches further into the folder; (3) loads up to two matching clips if the review list has room.
- **One strict judge** (`niche-screener.ts`): looks at four small stills, answers MATCH / NO_MATCH / UNSURE with what it saw and why. "A clip does not match because a caption could be written to connect it." Only a MATCH is loaded; UNSURE is set aside marked "Not sure". The caption writer no longer decides anything about niche. If the model cannot be reached the clip goes back in line — **nothing is ever loaded unchecked**.
- **It learns from the owner:** "Bring it in anyway", "It belongs — keep it", the bulk remove button, and rejecting a flagged clip all become examples shown to the agent with every later clip.
- **It never rejects, approves or publishes, and never touches Drive.** Taking flagged clips off the review list is the owner's press: "Remove all N from this list…" (two steps; rejects in the app through the normal approval record; each one can be brought back from "Not on topic").
- Limits: 8 looks per brand per round, 120 a day. After 30 clips in a row with no match it says so on the page but keeps the same pace (changed 2026-12-09 — see below).
- Model: `claude-opus-5-5`, falling back to `claude-sonnet-5-5` (env `NICHE_AGENT_MODEL`).

### On the page
- "On duty" strip for each agent (Review tab: niche agent; Schedule tab: timing agent): last round, what it found, earlier rounds. Turns amber if three rounds in a row are missed.
- Best-time cards now show **General research says / This account's own numbers say / Verdict**, with the share of the decision each side has, confidence, posts studied, hours tried, and who ruled.
- Review rows carry "Off niche" / "Not sure it fits" with the agent's reason; a banner counts them and offers the bulk remove.

**Database (applied to production before deploy, additive only):** new columns on `BestTimeProfile`, `DriveSourceClip`, `ContentItem`; new tables `PostMeasurement`, `AgentRun`.

**Tested locally:** 12 checks on the timing arithmetic (no numbers → weight 0; 40 posts at one hour → low weight; a real 21:00 effect is found despite channel growth; no effect → no false finding; the ruling cannot leave its band; fair testing picks an untried near-equal hour) and 27 on the niche agent with stand-in clips (flags but never rejects; non-matches leave the queue; matches load first; a clip being looked at is never handed out twice; owner rulings become examples; unreachable judge is never a verdict; slow mode). Keep and remove buttons exercised on a local test brand, phone and desktop, no sideways scroll.

**Not provable locally:** there are no API keys in the build environment, so neither model call nor a real Drive folder was exercised before deploy — see the live check below.

**Scope note:** Auto Post brands (which publish with no approval step) have no niche gate; this was asked for under Human Studio.

## Agents live: first results, the waiting lists cleared, and niche changes (2026-12-09)

**Both agents are running in production** (deploy `b589d91`, then `c1d6f92` and the duplicate guard after it).
- Niche agent: a round every 15 minutes on `claude-opus-5-5`. Rulings read back from the database are sensible — gemstone clips flagged under "Travels"; a Ferrari clip matched for "Super Cars"; a sports car refused and loose sapphires matched for "High Sapphire Jewelry Only".
- Timing agent: hourly, rulings by `claude-fable-5-2`. Only one account (Lifestyle's YouTube: 9 posts, 8 different hours tried) has enough history to get a share of the decision (26%, medium confidence). Every other account is decided by general research alone, and the page says so. That share grows by itself as posts are published and measured.

**Owner's instruction: "delete all pendings and upload only related to niche."** Done in the app only — nothing in Drive was touched:
- 43 waiting clips removed from the Human Studio review lists (Baza Boutique 20, Gem Boutique 17, Lifestyle 5, Maison d'Or 1), each with a normal approval record saying why. Clips the agent had already confirmed as matching were kept. Their source clips sit under "Not on topic" and can be brought back one by one.
- Lifestyle's remaining 9 waiting clips were removed the same way after the niche-change problem below was found: they had been loaded for the brand's previous niche. Their source clips went back in line to be judged against the new one.
- AI Studio waiting lists were not touched (they are written content, not Drive clips).

**Problem found in the live data, fixed in `c1d6f92`: a changed niche left the old rulings in force.** The Lifestyle brand was switched from everyday vlogs to gemstones and jewellery. Its gemstone clips stayed on "Not on topic" (61 of them), stayed flagged on the review list, and the owner's earlier "remove these" presses were being shown to the agent as examples of what does *not* belong — all answers to a question about the old niche.
- `Brand.nicheScreenedFor` records which niche the stored rulings were made for (`agents/niche-reset.ts`).
- When it differs from the brand's niche, everything is wiped: set-aside clips go back in line, verdicts and the owner's examples are cleared, waiting clips are un-checked so the agent looks at them again (still flag-only — removing is the owner's press).
- Checked in three places: when the niche is saved, at the start of every agent round, and before any pull loads a clip. A niche edited while a round is running drops that round's rulings.

**Also changed: no more slowing down in a shared folder.** Three brands point at the same whole-Drive folder, so each one meets long runs of the others' clips. The agent used to drop to 2 looks a round after 30 misses, which left "Super Cars" with 20 clips unlooked-at for hours. It now says the run of misses on the page and carries on at 8 a round.

**Second problem found in the live data: the Drive holds the same video two to four times.** A dozen clips are each stored three times under one name (different file ids). Every copy was being looked at, loaded and offered for approval — the owner had rejected one video three times over — and each copy used up one of the day's looks.
- Each Drive file now carries a content fingerprint (`DriveSourceClip.contentHash`: Drive's own md5 checksum, or size + name when there is none). Files pulled before this get theirs the next time the folder is listed.
- `setAsideDuplicates()` keeps one of each set of identical files and marks the rest `DUPLICATE`: a copy already loaded, rejected by the owner or set aside stands for the whole set; otherwise a copy the agent already matched, else the first queued. A clip the owner asked for by hand is never marked. A new file that is a copy is recorded but never queued, so it takes no place in line. Per brand — the same file in another brand's folder is not a copy there. Nothing in Drive is touched.
- The agent's round note says how many copies it skipped.

**Third: matches are loaded before the search goes on.** With the full 8 looks a round, a round ran out of time before loading what it had found (Lifestyle: 10 matches in line, empty review list). The round now loads up to two waiting matches first, then looks further, and its note says how many matches are still in line.

**Tested:** 15 checks on the duplicate rule (which copy is kept in each case, other brand untouched, nothing marked is ever handed out to be looked at or loaded, a late ruling does not revive a copy), 20 new checks on the wipe (nothing happens when the niche is unchanged; set-aside clips return; no verdict or owner example survives; waiting clips stay waiting; decided items untouched; a round on a stale brand wipes first) plus the existing 28 + 12.

**What each brand's folder actually holds** (so an empty list is not mistaken for a fault): "Travels" (Baza Boutique) points at a folder with only gemstone clips — the list stays empty until travel videos are put there or the niche/folder is changed. "Super Cars" finds only the odd match in the shared Drive.


## agency-agents installed, and what its reviewers found (2026-12-11/12)

**Installed:** 27 role files from `msitarzewski/agency-agents` (MIT, commit `dca2ec4`) in `.claude/agents/`: marketing (content, Instagram, TikTok, short-video editing, YouTube optimisation, growth), design (UI, UX, brand, finish-gate review), engineering (frontend, backend, code review, AI, prompts, payments, database, minimal change), security (app security, secrets, AI-written-code audit), testing (reality check, accessibility, API, evidence) and product. Each copy uses the session's own model (`model: inherit`) and ends with this project's house rules (look-only on live content, Drive never touched, approval step kept, no secrets, Stripe test mode, no git). Left out: the other ~300 roles (unrelated fields), and the Chinese multi-platform publisher (posts to sites this app does not use). The library's install script was not run.

**Used on the project** — four read-only reviews (security, billing, the writing instructions, accessibility). Every finding below was re-checked in the code before anything was changed.

Fixed:
- **Anyone could use the owner's dashboard without signing in.** With no sign-in cookie the site acted as the owner's own ("house") business, so a stranger with the address could approve, publish, connect accounts or browse the Drive. Now nobody signed in is sent to `/login`; the owner reaches their brands with the owner (admin) sign-in — "Owner of this site? Sign in here" on `/login`, which returns to the brand list. The owner sign-in now lasts 7 days like a business sign-in. Routes answer 401 before reading anything.
- Admin actions (create a business, change a plan) now check the admin sign-in themselves; a page layout does not guard server actions.
- The admin check now also requires the cookie to name the admin email, so a business cookie can never pass as an admin one.
- "Upload edited clip" now only replaces clips still waiting for approval (what posts must be what was approved), and only accepts a file in this app's own storage.
- Stripe: buying a new plan ends the earlier subscription (unused part credited) instead of charging for both; news about a replaced subscription no longer changes the plan; a checkout whose payment has not arrived does not hand out the plan; "incomplete"/"paused" are no longer shown as active; the payment provider's raw error text is no longer shown to customers.
- Writing instructions: the Drive writer was told the title is never posted, but it is the YouTube title — now written as one (under 60 characters, searchable words). Captions get a shape (hook line, detail, one call to action, 3–5 hashtags that describe the clip); no invented gem/metal facts, prices or offers; the on-screen line is no longer always "POV: …" and is capped in code; brainstorm ideas must sit inside the niche and may not claim to know what competitors posted; script HOOK/CTA have word limits. Unverified numbers in the role files (engagement rates, "algorithm facts") were not used.

Not changed yet (owner's call or larger work): subscription status does not limit anything (a cancelled business keeps access); the monthly item limit is shown but not counted; no "manage subscription" page; no limit on sign-in attempts; captions are written once and sent unchanged to every platform; YouTube category is Education (27) rather than Howto & Style (26). The accessibility review stopped at a usage limit before reporting.

## AI Studio: Higgsfield video from the post's caption (2026-12-12)

The owner asked for `wide-trace/open-higgsfield` "for AI Studio to generate videos from the captions". That repository is a complete web app (a Next.js studio for Higgsfield's paid API), not a skill, and it has **no licence file**, so none of its code was copied. It was read (cloned read-only outside the project) to learn the API, and AI Studio's existing paid "AI generated video" step now talks to that same API itself:

- `apps/api/src/render/ai-video-clip.ts`: Higgsfield is the first choice when `HIGGSFIELD_API_KEY` (`id:secret`) is set; MuAPI stays as the second. `POST {base}/{model}/text-to-video` with `Authorization: Key id:secret`, 9:16, 720p, no generated audio (the renderer adds voice and music), 8 s (`AI_VIDEO_SECONDS`), an `Idempotency-Key` per content item; then `GET {base}/requests/{id}/status` until `completed` (`video.url`), `failed`, `nsfw` or `canceled`. Models are a fixed list (Seedance 2.0 Mini — the default — 2.0 Fast, 2.0, 2.5; `HIGGSFIELD_VIDEO_MODEL`). Higgsfield's own price check for one silent 8 s 720p vertical clip (2026-12-12, nothing generated): Mini 8 credits, 2.0 Fast 20, 2.5 56; the owner's account then held 17.56 credits (Lite plan), so Mini was made the default. Those prices come from Higgsfield's studio catalogue; whether its developer API bills the same balance at the same rate is not confirmed. Base URL `HIGGSFIELD_API_BASE_URL`, default `https://platform.higgsfield.ai` (Higgsfield's pages name both that and `api.higgsfield.ai`; the docs site could not be opened from here).
- The clip is drawn from the **caption Claude wrote for the post** (hashtags, links, @handles, emoji and follow/comment lines removed), with the title as fallback; still no on-screen text or logos, child-safe wording for made-for-kids brands.
- A clip still being made is remembered as `hf:<request id>` and collected later from Higgsfield, never paid for twice; old MuAPI ids are still collected from MuAPI.
- Unchanged: off by default per brand, every clip is flagged as a real cost, the owner's Drive footage wins over a generated clip, nothing posts without approval.
- Tests: 20 checks against a local stand-in service (key format, provider choice, model list, caption cleaning, request shape, polling, resume, still-cooking, refused prompt, out of credits) — all pass. **Not tested against the real Higgsfield service**: no key is on the site yet, and a real clip costs credits.

To switch it on: add `HIGGSFIELD_API_KEY` (from Higgsfield's API keys page, `id:secret`) in Vercel → Settings → Environment Variables, redeploy, then press "Turn on" under AI Studio → AI generated video on a brand.

## YouTube agent skill installed, and what it found in the real titles (2026-12-13)

**Installed:** `Jakeschincariol/youtube-agent-skill` (MIT, commit `a2feb21`) — eleven skills in
`.claude/skills/yt-*` (`/yt-script`, `/yt-package`, `/yt-seo`, `/yt-shorts`, `/yt-plan`,
`/yt-viral`, `/yt-retention`, `/yt-edit`, `/yt-chapters`, `/yt-comment`, `/yt-audit`) with their six
Python tools, plus `LICENSE-youtube-agent-skill`. Every file was read first: the tools use only the
Python standard library, only read the files they are given, and make no network or shell calls.
Each skill got a "House rules for this project" block: the brand is the voice (no
`~/.claude/youtube/voice.md` here), never invent a fact, kids brands follow docs/compliance.md,
nothing is approved/published/changed by the skill, database reads only, never touch Drive.

**First use — look-only check of all 331 YouTube items** (title checker `yt-package/title.py`, hook
scorer `yt-script/hookscore.py`; read-only query, nothing changed):

| Finding | Numbers |
| --- | --- |
| Titles that were notes to the owner, not titles ("OFF-NICHE FLAG: … recommend the approver reject") | 14 — **1 is live on gem-boutique's YouTube**, 1 is waiting on gem-boutique, 12 rejected |
| Titles over YouTube's 100-character limit (the publisher cuts them) | 11 (2 waiting in tiny-tunes AI Studio) |
| On-screen line repeats the title's words (the skill: "same promise, different words") | 34 of 58 waiting |
| On-screen lines that open with "pov" | 251 of 251 — all written 5–9 Dec, before the 12 Dec "vary the opening" change; no clip written since to judge it |
| Waiting titles that describe the camera shot ("Showing off…", "Opening…") | 9 of 58 |
| Title score vs the owner's own choices | published avg 59, rejected avg 65 — the score does **not** predict what the owner keeps, so it is not used to block anything |

The hook scorer is built for 9–24-word spoken openings, so its numbers on our short on-screen lines
(avg ~37) are not meaningful; it is kept for AI Studio scripts.

**Fixed (from the findings):**
- `apps/api/src/render/public-title.ts` (new): `publicTitle()` removes a bracketed note to the owner
  ("(off-niche…, needs human decision)") and cuts at a word to YouTube's 100 characters;
  `looksLikeOwnerNote()` spots a title that is a note as a whole. Both AI title writers
  (`ai-drive-caption-writer.ts`, `ai-idea-generator.ts`) pass their title through `publicTitle()`.
- Human Studio and Auto Post (`drive-library-ingest.service.ts`, `drive-auto-post-ingest.service.ts`):
  a note-title goes back to the writer for a rewrite, the same way a Manager flag does (logged as
  "The title read like a note to you…").
- Auto Post only: if the rewrite is still a note, the clip is **held on the Review tab for the owner**
  instead of being posted automatically. This adds a human look; it never skips one.
- Writer instructions: subject in the first 40 characters (phones cut there), say what the viewer
  gets rather than describing the shot, the on-screen line says something the title does not, and
  never a note to the owner in the title.

**Tests:** 9/9 title clean-up cases + all 331 real titles (none empty, none over 100, only the 16
expected changed); note check on real titles: 14/14 notes handled (8 sent back, 6 cleaned), 0 ordinary
titles mistaken for notes, 6/6 made-up cases; `tsc --noEmit` clean.

**Owner's call (not changed by us):** the live gem-boutique video titled "OFF-NICHE FLAG: footage
shows a man spraying a black supercar…" can be renamed or taken down in YouTube Studio; the waiting
"Red Ferrari at golden hour (off-niche…)" can be retitled or rejected on its card.

## Photo editor tab (2026-12-13)

A stand-alone "Photo editor" tab in the top bar (`/photo-editor`), separate from the content engine. It runs entirely in the browser: open a photo, pick a frame (original, 1:1, 4:5, 9:16, 16:9), fill or fit with a background colour, rotate, mirror, zoom and drag, adjust brightness, contrast, saturation and warmth, then download JPG or PNG (or Save to Photos / Share on phones that support it). Nothing is uploaded or saved on the server. Signed-out visitors are sent to /login.

Live check (phone and desktop, generated test picture only): tab shows in the bar, editing works, Download JPG gave a real 1600×1600 JPEG, no page errors, no sideways scroll. The phone top bar was tightened so all four links fit. Screenshots: `backups/screenshots/2026-12-13/photo-editor-*.png`. Background removal (Phase 2 in `docs/photo-editing-phase0.md`) is not built yet.

### Photo editor: Product studio and Pro editor (2026-12-13)

The tab now has three modes: Quick edit (ours), Product studio (adapted from Product Image Studio, MIT) and Pro editor (PhotoCraft 0.24.6, MIT/Apache-2.0, official web build hosted in `apps/web/public/photocraft`). Details and licences: `docs/photo-editing-phase0.md`. Live check on desktop and phone with made-up test pictures: Product studio loaded a picture, Cutout ran, PNG export downloaded a real file; Pro editor started in about 4 seconds on desktop (after adding the one file missing from the release zip); no page errors, no sideways scroll. Screenshots: `backups/screenshots/2026-12-13/photo-editor-*-modes-*.png`.

### Photo editor: AI tools (2026-12-13)

Asked to check codegramdev/awesome-ai-image-tools. It is only a README list of links to paid or freemium websites (remove.bg, Slazzer, Cleanup.pictures, Let's Enhance, VanceAI, Pixlr, Fotor and others). It has no code, so there is nothing to install. Instead, the same three jobs were built as a new **AI tools** mode in the Photo editor. They run free on the person's own device and nothing is uploaded.

- **Remove background**: IS-Net general-use (from rembg's release, Apache-2.0), stored with fp16 weights (91 MB, downloaded once on first use). Results can show transparent, white, soft grey, black or a custom colour.
- **Erase objects**: you paint over the thing, then press Erase. Uses MI-GAN 512 (from IOPaint/Sanster, MIT), exported to ONNX (27 MB). The painted area is grown slightly and pasted back with a soft edge so no seam shows.
- **Upscale 2x / 4x**: ESRGAN-medium from UpscalerJS (MIT, 3 MB per size), run in tiles, keeps transparency, longest side at most 4096 px.
- The models run in onnxruntime-web 1.31.1 (WebGPU when the browser has it, otherwise WebAssembly) and TensorFlow.js 4.22.0, all served from our own site (`/ai`, `/ai-models`). Each model is kept in the browser cache after its first download. Sources, checksums and licences are in `apps/web/public/ai-models/README.txt` and `apps/web/public/ai/LICENSES.txt`.
- Live check on youtube.baza-boutique.com, look-only, with made-up test pictures, on a slow software-graphics test browser:
  - Erase: 6–8 s. The spot became plain background, at most 3 colour levels off.
  - Remove background: 16.8 s. Corners came out fully transparent, the subject fully solid, and the PNG download kept transparency (900×700 RGBA).
  - Upscale 2x: 300×233 became 600×466 in 51.6 s.
  - Desktop and iPhone 13: no page errors, no sideways scrolling.
  - Real computers with a graphics card are much faster; phones are slower.
- Repo and backups are about 150 MB bigger because the models live in `public/`.
- Screenshots: `backups/screenshots/2026-12-13/photo-editor-ai-*.png`.

### Photo editor: more AI tools and looks (2026-12-13)

Asked to install p-ranav/PhotoLab and vegidio/open-photo-ai into the Photo editor. Neither can be installed into a web page: PhotoLab is a Python/PyQt desktop app under GPL-3, and open-photo-ai is a Rust desktop app under AGPL-3 whose models are on Hugging Face (blocked here). Copying their code would force this paid site to be published as open source, so none of it was copied. Their main features were rebuilt with free models under permissive licences, all running on the person's own device:

- **Fix lighting**: IAT (Apache-2.0, two models under 1 MB in total) with "Too dark or too bright" and "Very dark photo" choices and a strength slider. Only the brightness change is carried to full size, so colours stay natural. **Auto colour** removes colour casts and grey haze with no model.
- **Colorize**: Zhang et al. SIGGRAPH 2017 (BSD-2), 68 MB with fp16 weights, in two parts.
- **Blur background / Black & white background**: reuses the background-removal mask, with a strength slider.
- **Upscale** now uses Real-ESRGAN general x4v3 (BSD-3, 2.5 MB) instead of TensorFlow.js ESRGAN-medium. On the test browser 4x took 2.6 s; the old 2x took 51.6 s. TensorFlow.js and the ESRGAN-medium files were removed.
- **Looks in Quick edit**: 12 one-tap colour styles with a strength slider, worked out from CSSgram recipes (MIT, Una Kravets) with our own names. They are done pixel by pixel so they work on iPhone.
- Not possible for free: face restore (CodeFormer is non-commercial, GFPGAN too heavy), separate denoise and sharpen models (heavy, or on blocked hosts), click-to-select (SlimSAM is on Hugging Face), and anime style (licence).
- Live check on youtube.baza-boutique.com, look-only, with sample pictures, on the slow software-graphics test browser. Desktop timings below; iPhone 13 was about the same.
  - Fix lighting: 12.6 s.
  - Colorize: 9.3 s.
  - Blur background: 17 s.
  - Upscale 4x: 166×149 became 664×596 in 2.6 s.
  - No page errors and no sideways scrolling on either.
- The repo grows by about 71 MB net.
- Screenshots: `backups/screenshots/2026-12-13/photo-editor-looks-*.png` and `photo-editor-ai2-*.png`.

### Photo editor: jewellery tools (2026-12-13)

The Photo editor is mainly for jewellery photos, so it now has tools for that. They are our own code (no model) apart from the cut-out, and they run on the person's own device.

- **Quick edit → Jewellery** (first section of the panel):
  - **Metal**: Auto, Silver & platinum, Gold or Rose gold. White balance is taken from the brightest near-white pixels (usually the backdrop), so colour casts go. Silver also loses coloured reflections; gold and rose gold get a little richer. Coloured stones are left alone.
  - **Sparkle**: clarity, fine sharpening and a lift on the brightest highlights, on brightness only.
  - **White background**: the smooth, light backdrop is grown from the picture's edge across soft gradients (darker corners included), plus enclosed patches that match it, such as the hole of a ring. It then becomes white, with a soft edge. Sharp edges stop it, so the piece is not touched.
  - **One-tap jewellery fix** sets Auto, sparkle 45% and white background 75%.
- **AI tools → Jewellery shot** (now the first tool), in one press:
  - cuts the piece out (IS-Net);
  - applies metal colour and sparkle, with white balance taken from the backdrop only;
  - centres the piece in a Square 1:1 (shops) or Portrait 4:5 (Instagram) frame, with an adjustable piece size;
  - background: white, soft grey, cream, blush, black or any colour;
  - under the piece: a soft shadow, a reflection, or nothing.
- The AI tools are reordered for jewellery work (Erase is now "Erase dust & marks"), and the page and mode descriptions now say the editor is made for jewellery.
- Tested with made-up ray-traced rings: a dull gold ring on a bluish backdrop, and a silver ring with a blue stone on a beige backdrop.
  - Locally: the backdrop, corners and ring hole all came out pure white (255), and the casts were removed.
  - Live on youtube.baza-boutique.com, look-only, on desktop and iPhone 13:
    - The quick fix gave a white corner (255) and takes about 0.4 s per change on the preview.
    - The Jewellery shot took about 20 s on the slow software-graphics test browser; changing it afterwards takes 0.3 s.
    - No page errors and no sideways scrolling.
- Screenshots: `backups/screenshots/2026-12-13/photo-editor-jewel-*.png`.

### AI video repos reviewed (2026-12-13)

Three repos were reviewed for making AI Studio videos from its generated prompts. None was installed, and none gives free AI video to a website:

- **synvia-corp/Open-Higgsfield** (MIT): a Python desktop/server app. Videos are paid per clip through VideoRouter, OpenRouter or Vercel AI Gateway (Vercel asks for $10 of credit first), or are made on the user's own GPU (Wan, LTX and others through stable-diffusion.cpp or Wan2GP). The only useful part for us is VideoRouter as a possible cheaper provider: one key, about 324 video routes, from about $0.07 for an 8 s 720p clip.
- **D3voz/openjutsu** (MIT): a Next.js front end over ComfyUI that edits an existing video. It swaps a person or an object, removes something, changes the background or adds an object. It does not make a video from a prompt. It needs an NVIDIA GPU (tested on 16 GB with 64 GB of RAM), ComfyUI with about a dozen custom node packs, and large model files. A 6 s 480p clip takes 6–13 minutes. It cannot run on Vercel.
- **wide-trace/open-higgsfield** (no licence, so nothing may be copied): a Next.js studio over Higgsfield's paid platform API. AI Studio already talks to that API in `apps/api/src/render/ai-video-clip.ts`; it is waiting for `HIGGSFIELD_API_KEY`.
- **Anil-matcha/Open-Generative-AI** (MIT), checked again at 03160dc: still a studio over MuAPI's paid API. AI Studio already has MuAPI as its second AI-video provider, waiting for `MUAPI_API_KEY`. Its free route is the desktop app driving the user's own Wan2GP install, which needs an NVIDIA or AMD GPU; image-only models run on a Mac. Nothing new to install into the site.

### AI Studio: free motion videos with HyperFrames (2026-12-13)

**heygen-com/hyperframes** (Apache-2.0, npm `@hyperframes/producer` 0.10.40) was installed. It is not AI generation. It turns an HTML page with animations into an MP4 by capturing it frame by frame in headless Chrome, and it is the first of the reviewed repos that runs free on our own servers.

- **What it does in the site.** Each AI Studio video waiting for review now has a **"Make motion version"** box.
  - The new version keeps the same script, voice-over (Edge TTS, espeak fallback) and music bed as the normal render.
  - The picture changes to animated captions in the brand's colours: each word pops in roughly as it is spoken, with a progress bar, a highlighted word in the hook, and a pulsing call-to-action.
  - There are two looks: **Bold colour** (the brand's colour, the default) and **Cream & gold** (with gold sparkles, the default for the jewellery skill pack).
  - **"Use the standard version"** switches back. The video stays in the review queue either way, so a person still approves exactly what gets posted.
- **How it works.**
  - `apps/api/src/render/motion-composition.ts` is our own template. It escapes all script text and uses only CSS animations (HyperFrames' CSS adapter), so there is no GSAP, no scripts and no network inside the page.
  - `motion-video-renderer.ts` renders it with `@hyperframes/producer` (page network blocked, telemetry off), mixes in the voice and music with the bundled ffmpeg, and uploads `renders/<brand>/<id>-motion-<time>.mp4` to Blob, next to the normal render. It never touches the database itself.
  - `app/api/motion-video/route.ts` is its own function (300 s) rather than a server action, so Chrome stays out of the brand page's function.
    - POST checks that the video belongs to the signed-in business, and only works on an AI Studio video waiting for review.
    - `GET ?check=1` is owner-only. It renders a 6 s sample and changes nothing.
  - Chrome comes from `@sparticuz/chromium-min` (MIT): a serverless Chromium build (~66 MB) downloaded into `/tmp` on a cold start, from the Sparticuz GitHub release (`MOTION_CHROMIUM_PACK_URL` can point elsewhere). Locally, `HYPERFRAMES_BROWSER_PATH` uses a local Chrome. `.puppeteerrc.cjs` skips Puppeteer's own Chrome download on install.
  - Fonts: Poppins and Playfair Display (SIL OFL 1.1) in `apps/api/assets/motion-fonts/`, with their licences.
- **Size and speed.**
  - The new function traces to 220 MB (ffmpeg 80 MB, ffprobe 79 MB, the rest small); Vercel's limit is 250 MB. ffprobe is needed because HyperFrames checks every finished file with it, and Vercel has none; `@ffprobe-installer/linux-x64` is run as its own program, like ffmpeg-static.
  - The brand page's function is unchanged at 115 MB and contains no HyperFrames files.
  - On one CPU, a 19 s jewellery script took 48 s end to end here, including the Chrome download.
  - Live on Vercel (owner-only check, Node 26.15): a 6 s sample rendered in 17.6–19.8 s, or 26 s on a cold start including the Chrome download. That is about 3 s per second of video, so a full 48 s script takes about 2.5–3 minutes, inside the 300 s limit. The button says "one to three minutes".
  - The box shows on review cards on desktop and phone, with no page errors and no sideways scrolling. It was not pressed on any real video.
- Screenshots: `backups/screenshots/2026-12-13/motion-video-*.png`.
- **Needs** Node 22.19 or newer on the server. The route says so plainly if the server's Node is older.
- **Downloaded for review (outside the repo, untrusted):** `/home/user/ext/heygen/hyperframes` at 1c0d80d. Nothing was copied from it. The npm packages are used unmodified, and HyperFrames' usage telemetry was never run.

### Wan2.2 reviewed (2026-12-13)

**Wan-Video/Wan2.2** (Apache-2.0, checked at 1ea34ff) is Alibaba's open video model: the weights and the Python code that runs them, not an app or a service. It was not installed:

- The smallest model (TI2V-5B, text or image to 720p 24 fps) needs a GPU with at least 24 GB (e.g. RTX 4090). Its README says a 5 s clip takes up to about 9 minutes on one such card.
- The bigger models (T2V/I2V-A14B, S2V-14B) need 80 GB on one GPU, or several GPUs.
- Vercel functions have no GPU and allow 250 MB, so it cannot run inside the site. Running it free means the user's own NVIDIA PC (24 GB card; less with community low-memory tools such as Wan2GP or DiffSynth-Studio, but slower) or a rented GPU (not free).
- Wan models are already reachable the paid way: AI Studio's MuAPI provider has a Wan model on its allowed list (`apps/api/src/render/ai-video-clip.ts`), waiting for `MUAPI_API_KEY`.
- Downloaded for review only: `/home/user/ext/wan/Wan2.2` (untrusted, nothing copied, nothing run).
- **Checked the user's VPS for Wan2.2 (2026-12-13, read-only through the Hostinger connection):** Hostinger KVM 2, 2 vCPU, 8 GB RAM, 100 GB disk, Ubuntu 22.04, no GPU (Hostinger's VPS plans have none). Wan2.2's smallest model needs about 20 GB just to load at normal precision, and it is meant for a 24 GB GPU. Even squeezed down (4-bit community builds), two CPU cores would take many hours per 5 s clip. Nothing was installed on the VPS.

## Brand page: Setup easier to find on desktop (2026-12-14)
- A colleague couldn't find the connected accounts on desktop ("only on the mobile view"). Checked live, look-only: the Setup tab was there on desktop, but only as a small word in the top-right of the bar, and between about 760px and 830px wide it was cut off the edge.
- The desktop tabs now carry the same icons as the phone's bottom bar.
- The brand header has a new "Accounts" button around the platform icons. It opens Setup at Connected accounts (`#accounts`).
- From 761px to 1100px wide the tabs take their own row, centred and wrapping, so none are cut off.

## Facebook Page picker help, Drive folder pop-out (2026-12-14)
- A colleague's Facebook sign-in showed only one Page in the picker. The app asks Facebook for every Page (with paging), so the cause is which Pages were ticked on Facebook's own screen. The picker now explains how to share the rest ("Edit access", opt in to all Pages). Screenshots: `backups/screenshots/2026-12-14/facebook-page-picker-*.png`.
- The same colleague asked for the Drive folder to be picked in a pop-out window instead of a dropdown. The Setup dropdown and the in-page list are replaced by one window (My Drive → subfolders, search within a folder, "in use" marker, Use this folder / Stop using Drive / Cancel; a bottom sheet on phones). Live, look-only check: opens, lists folders, Esc closes, no sideways scroll on a phone. Screenshots: `drive-folder-popout-desktop.png`, `-phone.png`.
- The live check showed exactly 100 folders at the top of My Drive: the old single-page limit. With plain alphabetical order "2. Maison Do’r", "3. SILVER BOUTIQUE" and "4. BAZA BOUTIQUE" fell past that cut-off. The list now follows every page (164 folders live) and sorts 1, 2 … 10 naturally.
- "Stop using Drive" now really clears the folder (an empty value used to change nothing). Only `Brand.driveFolderId` changes; nothing in Drive is touched.

## Advertisements, Phase 0 (2026-12-14): built, tested, now switched on
- New module under `/advertisements` (14 sections) with its own tables, permissions, approvals, budgets, money records, leads and audit log. Design, security and plan: `docs/advertisements/`.
- Off in production: `ADVERTISEMENTS_ENABLED` is not set, so `/advertisements` and `/api/advertisements/*` return 404 (checked live) and the nav link is hidden. The live database has not been changed.
- Tests on a local database: 15/15 acceptance tests pass (`npm run test:ads -w @baza/api`), existing brand isolation tests 2/2, web type check clean, `next build` passes. UI checked at desktop and phone widths: `backups/screenshots/2026-12-14/ads-*.png`.
- Nothing can spend money in Phase 0: launching is refused and recorded. Phase 1 (Meta sync, campaigns created paused) needs `META_ADS_ACCESS_TOKEN`.
- Switched on (owner said go ahead, 2026-12-14): the Ads SQL was applied to the live database in one transaction (15 tables, 37 indexes, 5 foreign keys; brands unchanged at 9), `ADVERTISEMENTS_ENABLED=1` was added on Vercel and production redeployed. Signed-out visitors are sent to sign-in.
- The three supplied Meta accounts were added from the app ("Add the supplied accounts"). Maison D'or is assigned to "Maison Dor Jewelry". Baza Boutique (primary) and Ceylon Gem Boutique are added without a brand, because no brand has those names; the owner picks the brand under Ad accounts > Edit. Silver Boutique still has no mapping. Nothing has been checked against Meta yet (no token).
- Live look-only check: all 10 sections 200 at desktop and phone width, no sideways scroll. Screenshots `backups/screenshots/2026-12-14/ads-live-*.png`.
- (Earlier, before switching on) Waiting for the owner: apply the SQL to the live database, assign the supplied Meta accounts to brands (only Maison D'or matches by name; Silver Boutique has no confirmed mapping), set the flag.


## Advertisements, AI agents (2026-12-14): built, tested, live

Four advice-only AI agents look after each brand in **Advertisements → AI agents**: an ad account reviewer, a
best-practices researcher (web search), a competitor scout (public web only) and a campaign brainstormer whose ideas
can be turned into a campaign draft. They cannot approve, launch, change budgets or spend. Research notes are kept only
when their links really came from the search; account advice shows the records it is based on. Each brand page now has
an "Ad agents" link with a count of new notes. Runs weekly per brand on an hourly cron, capped at 16 runs a day per
business; cost per run is estimated and shown. Tables added to the live database (additive). Tests: 10/10 agents,
15/15 ads. See `docs/advertisements/AD_INTELLIGENCE_CHANGELOG.md`.


## Advertisements, Facebook login per brand (2026-12-14)

Each brand can now connect its own Facebook login for its Meta ad accounts, from Advertisements → Ad accounts or the
brand's Setup tab. Sign-in is on Facebook's page (Composio), read-only (it can only list ad accounts), and the brand then
picks its ad accounts from that login's own list, so account ids are never typed or invented. Check access goes through the
brand's own login. No database change. Tests: 11/11 new, 15/15 ads, 10/10 agents.


## Advertisements, Running ads + Performance coach (2026-12-14)

**Advertisements → Running ads** shows every campaign and ad on each brand's Meta ad accounts, made in Ads Manager or
here, with 7- and 30-day numbers (N/A where Meta gave none). It syncs hourly and on "Sync now", read-only, through each
brand's own Facebook login. A fifth agent, the **Performance coach**, reads those numbers every 2 days and says how to
keep the ads performing; it has built-in checks that work without AI. Four additive tables. Tests: 16/16 new, 15/15 ads,
10/10 agents, 11/11 Facebook login. Local screenshots: `backups/screenshots/2026-12-14/ads-running-local-*.png`.
Needs a brand's Facebook login and a linked ad account before any real numbers appear.


## Advertisements, create approved ads on Meta, paused (2026-12-15)

After approval by someone else, "Create on Meta (paused)" makes the campaign, ad set, photo/video, creative and ad on
the brand's own Meta ad account through its own Facebook login, all PAUSED, with a lifetime budget equal to the approved
total, then reads them back to confirm. A strict allowlist means nothing can be turned on, changed or deleted from here;
steps are saved and tagged so a retry never makes duplicates. Sales/Enquiries goals, message buttons and existing posts
are not supported yet. Tested only against a fake Meta; no real ad account has been touched. New empty table AdLaunch.
Tests: 11/11 new, 15/15 ads, 8/8 studio, 10/10 agents, 11/11 Facebook login, 16/16 running ads.

## Advertisements, Ad Studio (2026-12-15)

Advertisements now opens on a brand-first **Ad Studio**: searchable brand cards with filters and one next-step button
each, and a studio page per brand that mirrors Human Studio with seven guided steps — sign in with Facebook, choose the
ad account, pick a photo or video (Drive, Instagram, Facebook or Content Engine; Drive is never changed), write the
words with AI suggestions and a Feed/Story/Reel preview, set budget and dates, send for approval (budget requests raised
together when there is no room), and see it live. The maker can never approve their own ad. Creating the ad on Meta
after approval is the next part and is not built; nothing here sends to Meta or spends. No database change.
Tests: 8/8 new, 15/15 ads, 10/10 agents, 11/11 Facebook login, 16/16 running ads.

## Human Studio, choose the socials per video (2026-12-15)

The approval card for a Human Studio clip now has **Where to post it**: tick YouTube, Instagram and/or Facebook, and
under Instagram / Facebook tick Reel, Post or Story. One approval sends the same reviewed video and caption to every
place ticked. The reviewed item keeps its own social (or moves to the first one ticked); every other social gets its
own approved copy (`ContentItem.copyOfId`) with its own approval record, so each one is scheduled, re-timed by the
timing agent per account, published, retried and cancelled on its own, and publishing code is unchanged. Only a social
that is switched on for the brand and really connected can be ticked (checked again on the server); the same video can
never be queued twice for one social; rejecting one card of a set leaves the Drive clip and the other cards alone.
TikTok stays off (no real posting yet). Each ticked social starts unticked except the one the clip was loaded for.
One new nullable column, `ContentItem.copyOfId` (`prisma/sql/2026-12-15-content-copy-of.sql`, applied live).
Tests: 11/11 new (`npm run test:multi-post`), 2/2 isolation. Tried end to end on local test clips only; nothing real
was approved or posted.

## Delete account, and backups that expire (2026-12-15)

**Delete account.** A signed-in business now has an **Account** page (`/account`, linked from the top menu) with its
details and a "Delete account" card that says what is deleted and what is not touched. Deleting needs the password
again and the business name typed out; it then removes the business, its brands and every row that belongs to them in
one go (`AccountErasureService`, `ERASE_PLAN` lists every table in order; a test fails if a new table with an owner
column is left out), signs the account out everywhere (a session for a business that no longer exists stops working at
once, on every device), and queues the outside clean-up: sign-ins held at Composio are revoked, files this site stored
(renders, library copies, music) are removed, and the Stripe plan is cancelled. That clean-up runs straight away and
again every hour (`/api/cron/account-cleanup`) until done. Nothing in the customer's Google Drive is ever touched, and
posts already published stay on their social accounts. The owner's own account can never be deleted. Deleting a single
brand now uses the same code, so it also clears the advert, timing and measurement rows it used to leave behind.
In **Admin** there is a "Delete a business" card for a customer who asks by email, and a "Deleted so far" list. Only a
note with no name in it is kept (`AccountErasure`: when, by whom, how many brands and videos).
Two new empty tables, `AccountErasure` and `ErasureTask` (`prisma/sql/2026-12-15-account-erasure.sql`, applied live).
Tests: 7/7 new (`npm run test:erasure`), plus all 84 existing. Tried end to end on throwaway local businesses only;
the real file removal, sign-in revoke and plan cancel can only run in production and have not been exercised yet.
Local screenshots: `backups/screenshots/2026-12-15/delete-account-local-*.png`.

**Backups.** The daily backup task now moves database snapshots older than 60 days (by the date in the file name) to
the backup Drive's trash, which Google empties after 30 days, so no snapshot outlives about 90 days. It only touches
`db_snapshot_YYYY-MM-DD.json` files in the Database Snapshots folder, always keeps the 14 newest, never deletes for
good, and runs only after that day's snapshot has uploaded. First clean-up is due in early February 2027.
Still open: the code repository, including `backups/screenshots`, is public.

## TikTok by hand — "Phase 0" (2026-12-15)

The site cannot post to TikTok yet (TikTok needs a reviewed developer app, and
Composio has no ready-made one). Until that exists, a person posts in the
TikTok app and the site makes that quick.

- Every video that has passed approval (Approved, Published, or Failed after
  approval) now has a fold-out on its card: **Post on TikTok by hand**.
  1. **Copy caption** — the caption (or the topic when there is none).
  2. **Download video** — the exact approved file. Our videos sit on Vercel
     Blob, which sends the file as a download when asked with `?download=1`.
     On a phone whose browser can hand a file to another app there is also
     **Send to TikTok app**: it copies the caption, loads the file and opens
     the phone's own share menu. If the phone wants a fresh tap once the file
     has loaded, the button changes to "Video ready — tap to send".
  3. **I posted it on TikTok** — a tick, with **Undo**. It is two plain lines
     in the video's "Who did what" trail (`tiktok-hand-mark.ts`); the newest
     wins. One video approved for several socials shows the same tick on each
     of its cards. Ticking saves in place, so the open row stays open.
- Nothing here posts anywhere, and the approval gate is unchanged: the
  fold-out is not shown on a video still waiting for approval, and the server
  refuses the tick for one (`markTikTokByHand` in `actions.ts`, which also
  checks the brand belongs to the signed-in business).
- Files: `apps/web/app/tiktok-by-hand.tsx`, `apps/web/app/tiktok-hand-mark.ts`,
  `apps/web/lib/tiktok-hand-mark.test.ts` (`npm run test:tiktok-hand` in
  `apps/web`, 7 checks), `brand-engine.tsx`, `actions.ts`, `globals.css`.
- Checked locally in a browser at computer and phone width on throwaway data:
  copy, download address, the share hand-over (with a stand-in share menu),
  tick, undo, a doctored form for a waiting video (refused) and another
  business's attempt on a video that is not theirs (refused).
- Not checked: the real share menu on a real iPhone or Android phone — the
  test used a stand-in. "Download video" is the fallback either way.
- Later options, not built: a hosted posting service (for example Upload-Post,
  paid) for a true "log in and connect", or our own TikTok developer app.

## Reshuffle, and what the niche agent learns (2026-12-15)

Owner's ask: a Reshuffle button on the brand page that swaps the 20 waiting
videos for 20 new ones, and an agent that gets smarter with every reject.

- **Reshuffle** (Human Studio brands with a Drive folder). It is not a reject.
  The up-to-20 waiting videos on screen leave the page, their Drive clips are
  parked as `SHUFFLED`, and new ones load in their place. Only lone,
  never-sent, Drive-sourced drafts are removed; a video that is a copy, has
  copies, or was ever sent is kept. Nothing in the Drive is touched.
  (`pipeline/drive-reshuffle.ts`, action `reshuffleBrandVideos`.)
- **Where the new 20 come from.** Unseen files in the folder first. Only when
  those run out do parked clips come back, oldest first — and only ones parked
  before the latest reshuffle, or more than 24 hours ago
  (`recycleShuffledClips` in `drive-source.ts`, called from
  `topUpDriveLibrary`). So two reshuffles in a row never show the same set,
  and a small folder eventually cycles.
- **Loading.** The button's own request loads what fits in about 100 seconds;
  the open page then keeps asking `/api/drive-library/refill` (2 clips a call)
  and refreshes itself until the list is full, the folder runs out, or Drive
  cannot be reached. With the page closed, the 15-minute and hourly jobs
  finish the job more slowly. A clip takes about half a minute, so a full set
  is roughly ten minutes.
- **Rejected stays rejected.** A rejected clip was already never loaded on
  that brand again; that is now covered by tests, including a re-uploaded copy
  of the same file and the reshuffle/recycle paths.
- **Learning** (`agents/clip-taste.ts`). The niche agent now sees the brand's
  latest approved and rejected clips (what each showed, plus the reject note)
  when it screens a new clip, and every 5 decisions it rewrites a short note —
  "this brand uses … / turns down …" — stored on the brand (`clipTaste`) and
  shown on the page under "What the niche agent has learned about this brand".
  One reject decides nothing; several of the same kind with nothing like it
  approved does. Per brand only. Changing the niche wipes the note and starts
  the count again; rejected files stay rejected.
- **Not on Auto Post.** Auto Post has no waiting list — every video it loads
  is posted straight away — so the button is not shown there and the server
  refuses it. (AI Studio got its own Reshuffle the same day; next section.)
- Removed drafts leave their polished file in storage; it is overwritten when
  the same clip is loaded again.
- Database: `prisma/sql/2026-12-15-reshuffle-and-clip-taste.sql` (6 columns on
  Brand, 1 on DriveSourceClip, additive).
- Tests: `npm run test:reshuffle` in `apps/api` (12 checks). Checked in a
  local browser at computer and phone width on a throwaway brand.
- Live, look-only (nothing pressed): the button and the panel show on the
  Human Studio brand pages at phone and computer width, not on AI Studio or
  Auto Post. On its first round after the release the real AI model wrote the
  note for the four brands that already had 5 or more decisions; the notes
  matched each brand's niche.
- Not checked: a real reshuffle against a real Drive folder (it reuses the
  Pull-from-Drive loader) — pressing it on a live brand is the owner's call.

## Reshuffle and learning on AI Studio brands (2026-12-15)

Owner asked again for the button "on every brand page", so AI Studio brands
have it too. Auto Post still does not (see above).

- **Reshuffle on AI Studio** (`pipeline/ai-studio-reshuffle.ts`). The up-to-20
  waiting videos on screen are removed and new ones are made in their place.
  It is not a reject and records none. Unlike a Drive clip, a made-up video
  has nowhere to go back to: it is deleted and its title is kept on the brand
  (`skippedTopics`, latest 120) so the same idea is not written again. A
  video that is a copy, has copies, or was ever sent to a platform stays.
- **Where the new ones come from.** One video per request, because each is a
  real render: first the ideas already written in the Studio tab (oldest
  first), then — only when none are left — up to 4 newly written ideas at a
  time. Never past 20 waiting. A video is claimed before it is rendered
  (`ContentItem.renderClaimedAt`) and only one request writes ideas for a
  brand at a time (`Brand.fillBusyUntil`), so two callers never make the same
  video. Nothing here approves or posts anything.
- **Who keeps it going.** The button's own request starts the first video.
  The open page then calls `/api/drive-library/refill` (two side by side) and
  refreshes itself. With the page closed, a new job every 5 minutes
  (`/api/cron/reshuffle-fill`) makes one video per brand per run, for up to
  2 hours after the press; it also carries on a Human Studio reshuffle.
- **Paid extras.** If the brand has AI video clips or AI background pictures
  switched on, the question shows a tick box ("can cost up to 20 of them")
  and the server refuses without it. Both live AI Studio brands have these
  off, so their renders cost nothing.
- **Learning** (`agents/idea-memory.ts`, `clip-taste.ts`). Before writing
  ideas the generator is given, for that brand only: what is already made,
  what was approved, what was rejected with the owner's note, what was removed
  by Reshuffle, and the "uses / turns down" note. Rules in its prompt: never
  repeat or reword a rejected or removed idea, steer away from the kind of
  thing that keeps being rejected, lean toward what is approved. Exact-title
  repeats are also dropped in code. The note is rewritten every 5 decisions
  (on a reject and whenever ideas are written) and shown under "What the
  studio has learned about this brand".
- Removed drafts leave their rendered file in storage (not cleaned up).
- Database: `prisma/sql/2026-12-15-reshuffle-ai-studio.sql` (2 columns on
  Brand, 1 on ContentItem, additive) — applied to live before the release.
- Tests: `npm run test:reshuffle-ai` in `apps/api` (15 checks). Checked in a
  local browser at computer and phone width on throwaway brands, with real
  Reshuffle presses and real local renders: 19 of 20 removed (the one also
  live elsewhere stayed), titles remembered, first new video arrived by
  itself, the route stopped at 20, the 5-minute job made one more with the
  page closed, the paid tick box was enforced by the server, forged forms for
  another business and for Auto Post were refused.
- Live, look-only (nothing pressed): the button, the new hint and the
  "What the studio has learned" panel show on both AI Studio brands at phone
  and computer width; Human Studio pages are unchanged; Auto Post has no
  button. The page sent no making-requests by itself, the new 5-minute job
  answers 401 without its secret, and a read-only check of every brand's
  counts before and after showed no change.
- Not checked: a real reshuffle on a live AI Studio brand (real renders, and
  the new idea rules against the real AI model) — pressing it is the owner's
  call. Time per video on live is an estimate (a minute or two); locally a
  render took 2–11 seconds with the stand-in voice and no stock footage.

## AI Studio videos: several matching clips per video (2026-12-16)

Asked: look at MoneyPrinterTurbo (github.com/harry0703/MoneyPrinterTurbo, MIT) and, if it helps, use it so AI Studio makes videos for free.

What it is: a Python desktop/server app that turns a topic into a short video (AI script, free Edge voice, free Pexels/Pixabay clips, subtitles, music). AI Studio already used the same free recipe (built on 2026-12-04 from the original MoneyPrinter request).

Not installed as an app, on purpose:
- It needs an always-on computer (Python, 4 CPU cores / 4 GB). The site runs on Vercel functions, which cannot host it; it would mean a separate server (nothing is installed on the VPS without approval).
- Its bundled music is, in its own README's words, "from YouTube videos" with possible copyright issues. Not safe for real channels.
- It has its own publish buttons, which would go around the approval step. Posting must stay behind approval.
- Most of its newer features are paid third-party video services.

What was taken (idea only, written fresh, no code copied): the background now changes with the script instead of one clip looping for the whole video.
- `render/pixabay-footage.ts`: `footageQueries` gives one search phrase per spoken card, `fetchStockFootageSet` finds and downloads up to 6 different clips together (safe search on, never the same clip twice, a failed download is skipped). Prefers the 1280x720 file when it is under 12 MB (was 960x540).
- Clips are chosen by their own labels, not by search order. The first live samples showed why: Pixabay matches any single word of a phrase, so "raw gemstone" returned a pasta machine, "jeweler workbench" a model aeroplane and "waves roll" a cartoon pig with cinnamon rolls. Now every search result is pooled and each phrase takes the best unused clip whose labels match it (`clipFit`: a word of the phrase in the labels counts 3, another word of the video counts 1, "AI-generated" loses 1; a clip is only used if it clearly fits). A phrase with no fitting clip keeps showing the clip next to it. If nothing fits at all, one plain topic clip is used, as before this change.
- `render/ffmpeg-video-renderer.ts`: `planSegments` cuts the background to the voice — the picture changes when the next card starts, no shot longer than 5 s, a reused clip carries on from where it stopped. `renderToBytes` makes the file without storing it; `render` stores it as before. Order of backgrounds is unchanged: the brand's own Drive clip, then the paid AI image (only if the brand turned it on), then free stock clips, then the plain animated background.
- `render/ai-script-writer.ts`: scripts written from now on end with a `FOOTAGE:` line (five plain search phrases in script order; child-friendly subjects only for kids brands). It is never spoken or shown. Scripts already in the backlog have no such line, so phrases are picked from their spoken words.
- Still free: Pixabay's API and the Edge voice cost nothing. No new keys, no database change.

Fix found on the way (Reshuffle, shipped 2026-12-15): the two routes that make follow-up videos after a Reshuffle (`/api/drive-library/refill`, `/api/cron/reshuffle-fill`) were not in `next.config.mjs`'s file-tracing list, so on the live server they had no ffmpeg and no speech data. The first new video (made in the brand page's own function) would have worked; the following ones would have come out as placeholder entries with no playable file, and Human Studio clips loaded there would have had no music or hook text. Local tests could not see this because the test machine has its own ffmpeg. Both routes now carry the files (checked in the build's trace files). Nobody had pressed Reshuffle on live before the fix.

Owner-only check: `GET /api/render-check?check=1&sample=gems|kids|plain` makes one sample video on the live server from fixed text and returns the file. It reads and writes no brand, video or storage. Anyone but the signed-in owner gets 404. `?check=1&search=a|b|c` lists what Pixabay returns for those phrases (labels and length only, no video).

Tests: `npm run test:footage` (18) — phrase picking, the FOOTAGE line, shot planning, clip selection and failures against a stand-in for Pixabay, and three real ffmpeg renders (several clips, no key, Drive clip). All other suites still pass.

Checked on live (2026-12-16, look-only, through the owner-only check; signed out gets 404; no brand or video touched):
- Gem sample: 24 s video, 5 different clips in 7 shots, made in 43 s. Rings, a blue gemstone, coloured gemstones, a diamond ring.
- Kids sample: 21 s, 5 clips in 6 shots, made in 46 s. Ducks on a pond, then a green hill.
- No-FOOTAGE-line sample: 20 s, 4 clips in 6 shots, made in 43 s. Ship's wake, rolling waves, sunrise on the sea, a sailing ship at sunrise.
- All 720x1280 with voice, music and captions. Picture strips: `backups/screenshots/2026-12-16/ai-studio-footage-samples.png`.

Not checked yet: a real AI Studio video made through the normal flow with the new footage; the AI writer's new FOOTAGE line in a real script; a full-length (about 48 s) video's making time on live (the 20-24 s samples took 43-46 s; the limit is 150 s); a real Reshuffle press on live.

## Human Studio: search every folder inside the main folder (2026-12-16)

Asked for: the owner's Drive keeps each business in one main folder ("1. BAZA GEMS", "2. Maison Do'r", "3. SILVER BOUTIQUE", "4. BAZA BOUTIQUE") with thousands of folders inside, one per product (for example "BZ1415 - PR Bluff - 12.64 Cts Cab"), each holding 10-20 videos and photos of the same piece. They do not want to copy files into a special folder. They want to point a brand at the main folder and have the engine go in, take the newest material first, and offer only a few from each product folder for approval.

What the real Drive looks like (measured look-only, nothing changed): 7,799 folders and 13,491 videos in all. "1. BAZA GEMS" alone has 3,629 folders up to 9 levels deep, 7,385 videos in 2,190 of them, 1,727 named with a stock code. Listing everything takes about 25 s for folders and 108 s for videos, so one full walk per check is not possible on the server (60 s limit). That shaped the design.

How it works now (`apps/api/src/render/drive-deep-scan.ts`, `drive-listing.ts`):
- Only for Human Studio brands whose Drive folder is a real folder. Auto Post, AI Studio and a brand set to the whole of My Drive (`root`) work as before (top level only).
- Folder map: every folder inside the brand's main folder, kept in the new `DriveScanState` table. Rebuilt in full once a day; in between, each check adds folders created since the last look.
- Video search: one newest-first list of videos, kept only where the video sits inside the brand's folders. Each check first reads anything uploaded since last time, then carries on backwards from where it stopped (up to 4 pages of about 460 videos). The place it reached is remembered, so the search of a large Drive finishes over several checks instead of starting again. When it reaches the oldest video it rests for 3 days, then goes round again (this catches files moved in from elsewhere).
- Every video found is remembered as "held" (`DriveSourceClip.status = HELD`) with its folder and its Drive date. Held videos are not shown and nothing is downloaded for them.
- Choosing what to offer (`chooseFromHeld`): newest first, and no more than 4 from one folder (`PER_FOLDER_LIMIT`). Waiting, used, reshuffled-away and rejected videos count towards a folder's 4; ones the niche agent set aside, and duplicates, do not. A folder gives more than 4 only when the whole search has finished (so no folder is still waiting to be found), every folder has had its turn and places are still free — then the folders that have given least go first. While the search is still going, free places stay free rather than being filled with more of the same product. Videos sitting directly in the main folder are not limited: the main folder is not a product folder (this also keeps a brand that still uses one flat folder working as before).
- Same file twice is caught (by content fingerprint) and set aside. Files over 200 MB are skipped (the server cannot process them in time).
- Changing a brand's folder clears the held list and starts the search again for the new folder. Videos already waiting, approved or published stay.
- The queue now hands the newest Drive video to the pipeline first. The folder name is given to the caption writer as a hint, with a rule never to put a stock code in the title, caption or hook.
- Nothing in Drive is moved, renamed or deleted. All Drive calls are read-only lists and downloads.
- Deleting an account also removes its `DriveScanState` rows.

On screen: the Human Studio card now says to pick the main folder and explains the newest-first and 4-per-folder rule, and shows a progress line ("Looking through N folders inside it. M videos found so far, K not shown to you yet. Still working back through older videos — reached March 2026"). "Pull from Drive" says when the search is still going.

Database (additive, `prisma/sql/2026-12-16-drive-deep-search.sql`, run on live 2026-12-16 before the deploy): `DriveSourceClip.folderId`, `folderName`, `driveCreatedAt` (all optional) and an index; new empty table `DriveScanState` with row level security on. No existing row was changed.

Tests: `npm run test:deep-search` (16, against a pretend Drive) — deep folders, newest first, the per-folder limit holding while the search is still going, sharing spare places evenly once it has finished, loose videos in the main folder not limited, new uploads jump ahead, the search is remembered between checks, duplicates and oversized files, older rows get their folder filled in and count towards the limit, folder change starts afresh, two brands never see each other's files, a Drive failure loses nothing, a re-search finds moved-in files, and only Human Studio brands with a real folder use it. All other suites still pass.

Found on live within minutes of the first deploy and fixed the same day: Silver Boutique LK was already pointed at its main folder; the search had reached only two folders with videos and filled the free places from them (14 waiting from "01. 3rings"). The first version shared spare places as soon as nothing else was on offer; it now waits until the search has finished. The 14 already waiting were left as they were (not changed by hand).

Not done: photos. The request also named photos; only videos are searched so far. Not decided yet whether photos become short slideshow videos or photo posts.

## Facebook Page video Stories (2026-12-16)

Asked for: "Facebook page stories is also must to click and post." Story was greyed out for Facebook because the connection service (Composio) has no tool for a video Story on a Page (checked again today: Page video, Page Reel and photo Story only).

How it works now (`apps/api/src/integration/facebook-page-story.ts`, called from `composio-facebook-publisher.ts` for placement STORY):
1. The Page's own sign-in value is read through the brand's existing Facebook connection (`GET /{page}?fields=access_token` via Composio's proxy). It is held in memory for that one post only, sent only in an `Authorization: OAuth` header to Facebook's own hosts, and never logged, stored or put in an error.
2. `POST graph.facebook.com/{page}/video_stories upload_phase=start` → video id + upload address. The upload address must be on rupload.facebook.com or nothing is sent.
3. `POST {upload address}` with a `file_url` header: Facebook fetches the finished video from our public link.
4. `POST .../video_stories upload_phase=finish, video_id` → published. Retried for up to 90 s while Facebook is still processing; a refusal waiting cannot fix stops at once.
- A Story takes no caption. Each Story is its own card on the Schedule, like every other placement.
- Errors show Facebook's own words with links and sign-in values removed.
- Permissions: the connected Facebook sign-in already has `pages_manage_posts`, `pages_read_engagement` and `pages_show_list` (checked look-only today), so no reconnect is needed.

The Story option is now tickable on the approval card and in each brand's Setup defaults (`packages/shared` PLACEMENT_OPTIONS).

Tests: `npm run test:fb-story` (8, against a pretend Facebook: the three steps, waiting while processing, plain-word refusals without sign-in values or links, a permanent refusal not retried, time limit, refusing a foreign upload address, bad input refused before any call). `test:multi-post` (12) now ticks Facebook Post + Story and checks two uploads go out.

Not checked yet: a real Story on a real Page. Facebook's own documentation could not be opened from here (host not reachable), so the steps follow Meta's published Page Stories guide as summarised by search results; the first real post is the real test. Facebook's length limit for a Page video Story is not confirmed here; a video Facebook will not take comes back as a failed card with Facebook's reason.

## Several Drive folders per brand (2026-12-16)

Owner's request (with phone screenshots of the "Change Drive folder" window): "I should be able to select multiple folders from the drive. If needed."

- A brand keeps its main folder (`Brand.driveFolderId`, unchanged, so every "does this brand use Drive?" check still works) and can add up to 9 more, stored in `Brand.extraDriveFolders` as JSON `[{id,name}]`. `Brand.driveFolderName` now remembers the main folder's name, so nested folders show a name instead of an id. Rules in `apps/api/src/render/drive-folders.ts`.
- Picker window (`apps/web/app/drive-folder-browser.tsx`): with no folder yet, rows say "Use this folder". Once one is in use, other rows say "Add this folder", and an "In use" list at the top has "Remove" for each folder (shown when there are two or more). "Stop using Drive" clears them all. The whole of "My Drive" can only be used on its own. Remove and Stop only change the brand's settings; nothing in Drive is moved or deleted.
- Human Studio deep search (`drive-deep-scan.ts`) looks through every folder inside all the brand's main folders. Videos directly in any main folder are not limited; product folders still give 4 each. Adding a folder keeps everything already found and starts the sweep again from the newest video so the new folder's older videos are found. Removing a folder forgets the unshown videos found so far (they are found again from the folders still in use); clips already shown or decided on are kept.
- AI Studio / Auto Post simple sync (`drive-source.ts`): one folder lists as before. Several folders list in one go with `('A' in parents or 'B' in parents)`. Checked read-only on the live Drive with the two "ALL CONTENT" folders: videos from both came back in one listing.
- Database: `apps/api/prisma/sql/2026-12-16-several-drive-folders.sql` (two add-only columns), applied to live before deploy.
- Folder names: brands set up before today have no saved name, and the short folder list on the page (100 folders by name) does not reach "1. BAZA GEMS" etc. The page now looks up the name of any folder in use it cannot name (`driveFolderNamesById`, GOOGLEDRIVE_GET_FILE_METADATA, read-only). First live picture also showed the "In use" box squashed flat inside the window; fixed (`flex: 0 0 auto`).
- Tests: `npm run test:drive-folders` (3) and `test:deep-search` (now 20, 4 new: two main folders, adding, removing, loose videos in any main folder). Other suites still pass: test 2, multi-post 12, footage 18, reshuffle 12, reshuffle-ai 15, erasure 7, fb-story 8. Web build passes.

## Fix: "Application error" right after approving with a schedule (2026-12-16)

- Cause: the Quick look row. The Stories viewer library rewrites the inside of its box, but React also kept its stand-in bubbles in the same box. When an approval added a new bubble ("Scheduled", which sits before "Published"), React tried to insert it next to a bubble the library had already removed → `insertBefore … not a child of this node` → whole page replaced by "Application error". The approval itself had already been saved, which is why posts went out fine.
- Reproduced locally on a pretend brand (Waiting + Published bubbles, then approve) and fixed: the library now gets an empty box of its own; stand-in bubbles live beside it until the viewer has drawn. Re-tested twice: no crash, row shows Waiting / Scheduled / Published.
- Added `app/error.tsx`: if part of a page ever fails to draw, a short "Anything you just saved has gone through — Reload" screen shows instead of the blank error.
- Live: commit 4044c07, deployment READY.

## Drag brand cards into your own order (2026-12-16)

- Each brand card on the dashboard (Human Studio, Ai Studio, Auto Post) has a grip at its top edge. Hold it and drag up or down (finger or mouse); the page scrolls by itself near the screen edge. Let go and the order is saved for this business. The grip also works with the arrow keys.
- Stored in `Brand.sortOrder` (new, nullable; `prisma/sql/2026-12-16-brand-sort-order.sql`, applied to live). Brands not placed yet come after placed ones, oldest first, so nothing moved until someone drags.
- `reorderBrands` server action: every id must belong to the signed-in business or nothing is saved (`brandOrderUpdates`, tests: `npm run test:brand-order`, 3/3).
- Checked locally on four pretend brands in a phone-sized browser with touch: drag last→first saved and stayed after reload; keyboard move saved.

## Failed posts: YouTube's daily upload limit (2026-12-16)

The dashboard showed 3 failed posts. Two (Baza Boutique 5 Dec, Luxury Lane 6 Dec) failed
on the "videoFile.s3key missing" fault that was fixed on 6 Dec (f7a5193); YouTube uploads
have worked since. One (Baza Boutique 7 Dec) was refused by YouTube: the channel's daily
upload limit was used up (429 "Video Uploads per day").

- `pipeline/youtube-daily-limit.ts`: recognises that refusal, and works out the next reset
  (midnight Pacific time, +15 minutes, summer/winter time handled).
- `ContentPipelineService.publish`: on that refusal the video is not marked failed. It stays
  APPROVED, is booked for just after the reset (locked, so the timing agent can't move it
  earlier), and a "Held until YouTube's daily limit resets" line goes in its trail. The
  publish-scheduled cron sends it then. Any other refusal still fails as before.
- The failed card explains the limit in plain words instead of showing the raw reply.
- The 3 old failed posts were not touched; "Try publishing again" on each is the owner's call.
- Tests: `npm run test:youtube-limit` (5).

## Human Studio: photos from Drive (2026-12-16)

- The deep search now also finds JPEG, PNG and WebP photos (not iPhone HEIC: the bundled
  ffmpeg 7.0 can't read it). Photos share the per-folder limit with videos, newest first.
- `render/photo-to-clip.ts`: a downloaded photo becomes a 7-second 1080x1920 clip — the whole
  photo in the middle, the same photo blurred behind it, a slow 6% push-in, silent sound track
  (so music can be added in the editor). About 2 s per photo. Done in `downloadDriveClip`, so
  the niche check, captions, hook text, editor and publishing all get a video as before.
- `DriveSourceClip.isPhoto`, `DriveScanState.photosIncluded` (SQL `2026-12-16-drive-photos.sql`,
  applied live). An older search record restarts its sweep once so photos it passed are found.
- The clip's trail says "Turned your photo into a short moving clip"; the brand page counts
  videos and photos separately.
- Nothing in Drive is changed: listing and downloading only.
- Tests: `test:photos` (2), `test:deep-search` (23).

## Video editor: Size & frame tool, save that confirms itself, your song on every video (2026-12-17)

- **Size & frame** (editor toolbar "Size"): Story 9:16, Post 4:5, Square 1:1 or As filmed.
  Drag the video to move it, pinch (or mouse wheel) to zoom, it snaps to the middle with yellow
  guides; Fit / Fill / Centre buttons and a zoom slider; the gap is filled with a blurred copy
  of the video or black. Tap the video to play/pause. Switching size works both ways
  (Post ↔ Story). Stored in `editorState` (`frame, zoom, offsetX, offsetY, background`).
- Server render: `render/clip-framing.ts` builds the ffmpeg crop/scale/overlay from the same
  maths the editor shows (only the visible part of the source is scaled, so a 4K clip stays
  fast). Canvases 1080x1920 / 1080x1350 / 1080x1080. Tests: `test:framing` (5).
- **"Saving didn't finish" when it had**: the 3:15 UTC save of the pink emerald-cut ring
  actually worked; the reply was lost (a 170 MB 4K clip plus a page refresh inside the save
  ran too long). Now the save no longer refreshes the whole brand page inside the request,
  the page allows 300 s, and when the reply is lost the editor asks the server
  (`checkClipEditLanded`) every 8 s for up to 5 minutes whether the save landed, then reloads.
  "Stop waiting" is offered. Checked locally by dropping the reply on purpose.
- Timeline thumbnails are now drawn from one hidden video onto small canvases (they were
  black on iPhone).
- **Owner's rule: every automatically made Human Studio video gets a song from the music
  library, and no POV/hook text.** `render/library-music.ts` picks one of the account's own
  songs at random (one song in the library = every video gets it) and mixes it at 80% under
  the clip's own sound. Nothing is burned in as text; the owner adds text in the editor. The
  editor opens showing that song and an empty text box. Empty library or a song that won't
  load = the video is made without added music, never blocked. Tests: `test:library-music` (2).
- Not changed: videos already waiting (open one in the editor and Save to redo it), Auto Post
  (posts the Drive file exactly as uploaded, by design), and AI Studio narrated reels.

## Video editor: Colour, AI touch up, Cover photo, lengths up to 3 min; finished edits keep their own sound (2026-12-17)

- **Sound rule for automatic Human Studio videos** (`apps/api/src/render/clip-sound.ts`): before a library
  song is added, the first 20 s of the clip are checked. Silent clips, raw phone clips (file still carries the
  camera make/model tags) and clips that are only quiet room noise get the song *in place of* their sound
  (`originalVolume` 0). Anything else — a finished edit exported with its own music or voice — keeps its sound
  and gets no song. A clip ffmpeg cannot read keeps its own sound. Calibrated on 8 real clips (iPhone raw:
  −45 dB, flatness 0.08–0.13; finished export: −18 dB, flatness 0.03). Test: `npm run test:clip-sound`.
- **Colour tool** in the clip editor: 9 looks (Original, Sparkle, Bright, Golden, Cool, Vivid, Soft, Vintage, B&W),
  Brightness / Contrast / Saturation / Warmth / Sharpness sliders, and **AI touch up** (`suggestClipTouchUp`,
  looks at 8 small frames and suggests settings, with a plain-words note). Preview uses CSS filters + a warmth
  multiply layer that match the ffmpeg render (`render/color-grade.ts`). The touch-up downloads the clip first:
  the static ffmpeg build crashes (exit 139) when it has to resolve a host name itself.
- **Cover photo**: "Let each app pick" / "A moment" from the video / "My picture" (upload to
  `cover-uploads/<accountId>/`, `/api/cover/upload`). Saved as `ContentItem.coverPath` (column added live
  2026-12-17, `prisma/sql/2026-12-17-cover-photo.sql`). Sent as Instagram Reels `cover_url`, Facebook video
  thumbnail (`/{video-id}/thumbnails`, best effort) and YouTube custom thumbnail (needs a verified channel).
  Stories have no cover. The approval card shows a small "Cover photo" tag.
- **Lengths**: Trim panel has 15 s / 30 s / 1 min / 2 min / 3 min picks; the editor allows up to 180 s.
  Automatic videos keep the 48 s cap (cron requests are 180 s). Longer edits use a faster x264 preset
  (≤50 s veryfast, ≤110 s superfast, else ultrafast) and the brand page `maxDuration` is 800 s (Pro + fluid).
  Measured on one CPU: 64 s 1080p clip = 121 s veryfast / 68 s ultrafast; colour adds ~60 s.
- Size still defaults to "As filmed".
- Next (separate update): split / delete parts of a clip, and overlay a second video or photo.

## Video editor: Split & delete parts, Overlay video/photo (2026-12-17)

- **Split & delete** (editor "Split" tool): split the clip at the playhead (0.1 s nudges), pick a part, delete it or bring it back. Deleted parts show striped on the timeline, are skipped while previewing, and are left out of the saved video. Stored as `ClipEdit.splits` / `ClipEdit.cuts` (seconds in the original clip; overlapping cuts merged). Render: `apps/api/src/render/clip-parts.ts` trims each kept part and joins them (`concat`) before size, colour, overlay and text; music runs on through the joined video. The cover moment maps to finished-video time.
- **Overlay** (editor "Overlay" tool): a second video or photo on top (picture in picture) — drag to move, size slider (15–100% of width), show from / until in finished-video time. Overlay videos play silently. Uploaded straight from the phone to `overlays/<accountId>/` (`/api/overlay/upload`, MP4/MOV/WebM/JPG/PNG/WebP up to 100 MB); Save refuses any overlay address outside the account's own folder. Drawn after colour, under the text.
- Tests: `npm run test:clip-parts` (kept parts maths; a real render with two parts deleted + a photo on top; cuts + video overlay + 9:16 + colour + text + song together). Local phone check: playback jumped 2.1 s → 4.9 s over the deleted part; saved video 5.2 s from the 8 s clip.

## Fix: the same video posted many times (2026-12-17)

**What happened:** on 17 Dec the 10:30 UTC run uploaded large videos to YouTube/Instagram/Facebook. Each run was stopped by Vercel's 3-minute limit *after* the platform had accepted the upload but *before* we recorded it. The next run (every 5 minutes) saw the video still "approved" and posted it again — about 8 times. Leftover temporary files from the stopped runs also filled the disk (ENOSPC), and Instagram "Request timed out" answers were for posts that had in fact gone live.

**Fix:**
- `ContentItem.publishClaimedAt` (live DB altered by hand: `ALTER TABLE "ContentItem" ADD COLUMN IF NOT EXISTS "publishClaimedAt" TIMESTAMP(3);`). `publish()` / `publishToAllEnabled()` claim the video with one atomic update before sending anything and release it when finished; a second run gets `PublishInProgressError` and sends nothing.
- If every placement already has a PublishLog, the video is marked Published instead of being sent again.
- The scheduled-publish cron now has 800 s (was 180 s), skips claimed videos, posts two at a time and stops starting new ones after 9 minutes.
- A claim older than 20 minutes means the run was cut off: the video is set to Failed with "Posting was cut off part-way — it may already be on X. Check the account before pressing Try publishing again". It is never re-sent automatically.
- Leftover temp files (older than 30 min) from cut-off runs are cleared at the start of each scheduled run, so the disk does not fill up.
- Instagram publish timeouts are treated as "probably posted" (UploadedButIncompleteError): recorded, flagged for checking, not re-sent.
- Tests: `test:multi-post` cases 13–14.

## Double-post Watch agent (2026-12-17)

Finds the same video posted more than once on a brand's YouTube / Instagram / Facebook, keeps the scheduled copy (the one recorded in PublishLog, else the first) and removes the extras through the brand's own connection. Where the platform refuses (Instagram does not let apps delete), the video's card says which copies to delete by hand.
- Matching (`pipeline/duplicate-watch.ts`): identical title/caption that starts like ours, same kind, within 4 h; Stories by picture fingerprint (ffmpeg 9×8 dHash, ≤10 bits apart) within the window our Story was due. Never touches anything that cannot be tied to one of our videos.
- `DuplicatePost` table (live DB created by hand) — each extra handled and reported once.
- Owner check: `/api/duplicate-check?check=1` (report only), `&apply=1` (remove). Cron `/api/cron/duplicate-watch` every 15 minutes.
- Only deletes social posts; never touches Drive or files.
- Tests: `test:duplicate-watch` (7).

## 2026-12-18 — Post alert agent (owner's bell)

- **What it does:** each time the publish-scheduled cron sends a scheduled video, the post alert agent
  (`apps/api/src/notifications/post-alert.ts`) writes one note: "Silver Boutique — posted to Instagram Reel and
  Instagram Story", with the topic, the time, "Open post" and "Open brand". If only some places went out it says
  "partly posted" and points to the brand. Nothing went out (held for YouTube's daily limit, failed) → no note.
- **Who sees it:** only the owner (admin sign-in acting as the house business). `/api/notifications` answers 404 to
  everyone else, so the bell (`apps/web/app/notification-bell.tsx`, in the top bar on every page) draws nothing for them.
  Opening the bell marks the notes read; read notes older than 60 days are tidied away.
- **Safety:** the agent only reads PublishLog rows and writes a Notification row; it never publishes, retries or
  changes a video, and it never throws into the publish run. One note per video and outcome (unique key).
- **Database:** new table `Notification` (added to Supabase, additive). Added to the account-delete plan, along with
  `DuplicatePost`, which the erase check showed had been missed.
- **Tests:** `npm run test:post-alert` (5 pass), `npm run test:erasure` (7 pass), web build passes.

## Posted Drive videos: stored copy removed after 30 days (2026-12-23)

- **Rule (owner):** Human Studio and Auto Post videos already live in Google Drive, so the site's own stored copy is
  removed 30 days after posting (`posted-video-cleanup.ts`, daily cron `video-cleanup`). AI Studio videos are kept.
- **Kept:** the post record, caption, links, cover photo and the Drive file id. Google Drive is never touched.
- **Rejected videos too (owner):** same rule 30 days after the reject; everything rejected before 2026-12-23 goes at once.
  The cron now runs hourly. The Drive originals of all 242 were checked to exist first.
- **Waits** while another copy is not posted yet, an ad uses the file, or the clip was loaded again.
- **Tests:** `npm run test:video-cleanup` (8 pass), web build passes.

## Priority Drive folders for Human Studio (2026-12-23)

- **Rule (owner):** besides its general Drive folders a Human Studio brand can have up to 2 priority folders. Their videos
  and photos always go first: pulls, hourly check, niche agent and Reshuffle (`render/drive-priority.ts`).
- **Noticed quickly:** the priority folders (and folders inside) are listed directly on every check, so files moved or
  copied in are found too. A video already shown, posted or rejected is never offered again.
- **Niche check skipped** for them (chosen by hand); approval is still needed, and earned freedom never approves them.
- **20-waiting cap stays:** with a full list they come in as places free up, or on Reshuffle. Reshuffle keeps a waiting
  priority video unless another new priority one can replace it.
- **Page:** "Priority folder" box in Studio with its own picker, an "Add videos to …" link that opens the folder in Google
  Drive (also beside Pull from Drive on Review), and a "Priority" label on the video.
- **Database:** `Brand.priorityDriveFolders`, `DriveSourceClip.isPriority` (added to Supabase, additive).
- **Tests:** `test:deep-search` (27), `test:drive-folders` (4), `test:reshuffle` (13) pass; web build passes.
- **Folders made (owner's request):** a "PRIORITY - ..." subfolder in each of the 7 brands' main Drive folders, set as that
  brand's priority folder. Brands sharing a main folder do not pick up each other's priority videos (`drive-deep-scan.ts`).

## Swipe to review (2026-12-23)

- **What:** a "Swipe to review" button on every brand's Review tab (`apps/web/app/swipe-review.tsx`). One waiting video at a
  time, full screen: right approves, left rejects, "Later" leaves it waiting. Buttons and arrow keys do the same.
- **Same human gate:** `swipeDecision` and the card's `decideApproval` share one server step (`runDecision` in `actions.ts`).
  The post time is picked on the server at each decision, so quick approvals never share an hour.
- **Undo:** a decision is sent 5 seconds later or with the next swipe. A refused one goes back to the end of the deck.
- **Social choice** starts on the video's own social and stays as set for the next videos while the deck is open.
- **Kids videos** need the kids check ticked per video before they can be approved.

## Watchdog agent (2026-12-23)

- **What:** `apps/api/src/agents/watchdog-agent.ts`, hourly at :57 (`/api/cron/watchdog`). Per business it finds: the same video
  (same file or same title) posted or booked twice on one social within 30 days, failed / cut-off / overdue posts, comments that
  could not be posted, a lost connection with videos booked on it, and agents that went quiet for 6 hours.
- **It only reads and reports.** It never posts, retries, moves, rejects or deletes.
- **Told once:** one row per problem in `WatchdogIssue` (unique key). New ones become ONE bell + Telegram message per round.
  A problem closes itself when it is gone; a check that could not run closes nothing. "Hide" lasts until the problem comes back.
- **Shown** on the dashboard under the morning brief, and given to the manager agent for the brief.
- **Different from Double-post Watch** (`duplicate-watch`), which removes accidental extra copies within 4 hours on the social itself.
- Failed comments now store the platform's real reason (`refusalReason` in `engagement-agent.ts`).
- **It looks before it worries you (added 2026-12-24).** When YouTube, Instagram or Facebook never confirmed a post, the watchdog
  reads the brand's own recent posts once (`listOwnPosts`) and says "it is there" (See post / Mark as posted) or "it is not there".
  The answer is kept in `WatchdogIssue.proof`. "Mark as posted" (`confirmFoundPost`) only corrects our own record, and only on the
  owner's press. An unconfirmed Story older than a day is dropped, since it has gone from the social anyway.

## SaaS phase 0: businesses, staff and roles (2026-12-24): **done**

- Staff page in the navigation (owners only): add a person, get a one-time
  link, change role, new password link, pause, remove.
- Baza Group of Companies is the first tenant, Prime Holdings Group the
  second (no owner sign-in yet: add one on its Staff page).
- Only the platform owner can add a business, and can open any business.
- Approved videos can no longer be edited or regenerated from an old page.
- Fixed: Advertisements → Brands crashed for everyone.
- Evidence: a browser run with owner, second-business owner, manager, editor
  and viewer (0 failures: isolation, role limits, stale pages, pausing, every
  ads page, phone width) and all `test:*` suites.
- Not in phase 0: sending the link by email,
  self-service sign-up, live payments.

## Password guessing is stopped (2026-12-24): **done**

- `apps/api/src/account/sign-in-guard.ts`: per 15 minutes, 8 tries for one
  email from one place, 40 from one place, 100 for one email from anywhere.
  Counted before the password is checked; only hashes are stored.
- Covers `/login`, `/admin/login` and the "Delete my account" password.
- Evidence: `test:sign-in` (7), and both sign-in pages in a browser.

## Comment tracking (2026-12-24): **done**

- `apps/api/src/agents/comment-payoff.ts` (hourly, `/api/cron/comment-payoff`,
  read-only): each comment the app posted is looked at after 12 hours, then
  daily for two weeks. Stores likes, answers, whether the video's creator
  answered, whether the person came back to the brand's posts, and whether
  the comment is gone (two misses in a row; a failed look never counts).
- `comment-lessons.ts` gives the writer, the reviewer and the brand memory
  what worked. Nothing is claimed below 6 results in a group.
- Automatic outreach pauses when half or more of at least 6 settled comments
  were removed. Replies on the brand's own posts carry on.
- Not tracked: comments pasted by hand (they have no id), and subscribers per
  comment (no platform reports it).
- Evidence: `test:payoff` (6), and the panel in a browser at two widths.

## Learning from the owner's edits (2026-12-24): **done**

- `apps/api/src/agents/owner-voice.ts` + table `OwnerEdit`: when a person
  changes a title, caption or on-screen text on a waiting video, the first
  version and theirs are kept (one row per video and field). Folder codes,
  spacing, and taking an agent's suggestion do not count.
- After 3 different edits the brand gets a style note, its standing lines
  (counted, not guessed) and two recent examples. Read by the Human Studio
  caption writer, "Regenerate caption", the reach agent, the idea generator
  and the brand memory. Per brand only. Script edits are not learned from.
- Examples have weights, treatments, origins and prices masked; an answer
  that copies a gap is written again without the examples.
- Captions written by hand before this existed were added without a first
  version, since it was not kept.
- Evidence: `test:voice` (6), and three saves through the review card in a
  browser, panel checked at two widths.

## Automatic caption tests (2026-12-24): **done**

- `apps/api/src/agents/experiments.ts`, Human Studio only: one test at a
  time per brand (how a caption ends, how it starts, how long it is). New
  captions are written in one of two ways, evenly shared; each still waits
  for approval. A caption that was changed, or not written as asked, does
  not count.
- Result: Instagram reach or YouTube views against a typical video of the
  test on that platform. Two looks only (10 and 16 measured videos of each
  kind) with a shuffle test; otherwise "no real difference". The winner goes
  to the caption writer and the brand memory.
- Starts only with 4+ measured posts in 45 days and a typical post at 20+
  views. Never on kids channels. Brands whose owner's style is known only
  test the ending. Off switch per brand, on by default.
- Facebook and Stories are not measured, so they do not count.
- Checked hourly in `/api/cron/manager`. Evidence: `test:experiments` (5) and
  the panel, with its switch, in a browser at two widths.

## Trend scout (2026-12-24): **done**

- `apps/api/src/agents/trend-scout.ts`, Human Studio, once a week per brand
  (`/api/cron/trends`, hourly, two brands at a time): searches YouTube through
  the brand's own connection for short videos of the last 45 days that did at
  least twice their channel's usual views, names up to 4 shared ideas, and
  matches them to the brand's own waiting and ready clips.
- An idea is dropped unless two real videos from different channels back it.
  It reads titles and numbers only, never the videos.
- "Load this one next" puts a ready clip first in line and gives the caption
  writer the idea (`DriveSourceClip.trendAngle`); that clip stays out of the
  caption tests. "Rewrite caption this way" uses the normal caption rewriter.
  Every video still waits for approval.
- A failed round is tried again a day later and keeps the old ideas.
- Evidence: `test:trends` (4) with fakes, and the panel in a browser.

## Schedule: posts can be moved by hand (24 Dec 2026)

- Hold the dotted mark on a post and drag it up or down: the day's times stay and the posts change places. Drop it on a day in the bar at the top to move it to that day (same hour if that account is free then, else its nearest free hour). Arrow keys work on the mark too.
- An opened post has "Move to" for any exact day and minute. "Publish now instead" is unchanged.
- Every post moved this way is pinned, so the timing agent leaves it. Undo puts the times back (the posts stay pinned).
- All or nothing: if a post was published, cancelled or re-timed meanwhile, nothing moves and the screen says so. Only already approved posts can move.
- Code: `apps/api/src/schedule/move-posts.ts` (`test:move-posts`), `apps/web/app/schedule-board.tsx`.
- Trend scout: asks YouTube about 50 videos at a time (its first live round failed because it asked for more).

## Double-booking guard (24 Dec 2026)

- Before a video is approved, its card and the swipe deck say when the brand already booked, posted (last 30 days) or is holding one that looks the same, with the date and a link. Booked posts on the Schedule are marked "Booked twice?" when the same social has another within 30 days.
- Signals, strongest first: same file, same title, same carat weight (plus a shared word), nearly the same title. Two different weights are never a match. It does not look at the pictures.
- It only points. Approving, moving and cancelling stay with the person. The hourly watchdog still reports exact repeats that are already booked.
- Code: `apps/api/src/schedule/double-booking.ts` (`test:double-booking`). No database change.


## Phase 1N — Sell Anything receiver: **built; awaiting secure configuration and live verification**

- Added POST `/api/integrations/sell-anything/ingest` in the Human Studio web app.
- HMAC-SHA256 signature validation over timestamp + raw request body, constant-time compare, five-minute replay window, strict Zod payload validation, 20 KB request cap, event/idempotency header binding.
- Registers/uses a separate `Sell Anything.lk` brand (`sell-anything`) under the Human Studio house account, GENERAL audience, DRIVE_LIBRARY mode; does not reuse Tiny Tunes Studio or Gem & Glow.
- Receives listing campaign as an `IDEA` only. No approval, scheduling, Drive file transfer, or publishing occurs.
- Consent and `publishingAuthorized:false` are required; payload schema excludes seller contact details and media binaries.
- Duplicate detection returns existing content item for the same stable idempotency key.
- No schema migration required; no real integration request tested yet.
- Environment variable `SELL_ANYTHING_INGEST_SECRET` must be set in the Human Studio Vercel project and match `CONTENT_ENGINE_SHARED_SECRET` in Sell Anything. Receiver returns 503 until configured.
- Remaining: deploy, configure secrets, test accepted request + replay + invalid signature + expired timestamp + missing consent, then select the Sell Anything brand's Drive folder separately.
- Evidence/spec: `docs/phase1m-sell-anything-receiver.md`.


## Phase 1O — Sell Anything media and Drive bridge: **media manifest built; Drive upload pending authorization**

- Sell Anything sender includes up to 12 ordered public listing image references, alt text, and a creative brief for vertical video, carousel, caption and thumbnail production.
- Human Studio receiver validates and stores the listing media manifest and creative brief in the content draft metadata (`scriptText`). Intake remains IDEA; no approval, scheduling or publishing occurs.
- Added dedicated Drive folder taxonomy and activation instructions in `docs/phase1o-sell-anything-media-bridge.md`.
- Direct Drive file upload is not implemented: Human Studio brand-specific Drive OAuth connection and folder access must be configured first. Receiver deliberately does not fetch arbitrary remote image URLs.
- Video file transfer is not included in this increment; only public listing image references are transferred.
- No live transfer test or Drive upload is claimed until both Vercel secrets and the brand Drive connection/folder are configured.


## Phase 1P — Listing-to-Video Production Studio: **workspace built; rendering and media import remain future work**

- Added protected route `/brands/sell-anything/marketplace-studio`, restricted to the signed-in account that owns the `sell-anything` brand.
- Lists received Sell Anything campaign drafts and parses the stored media manifest.
- Shows public listing details, source image previews, caption, creative brief, deliverables, consent state, Drive upload state and original listing link.
- Shows campaign/image/Drive/publish counters and an honest empty state.
- This increment is a production brief and source-media preview; it does not render MP4s, import files into Drive, schedule or publish posts. No DB migration required.
- Spec: `docs/phase1p-listing-to-video-studio.md`.


## Phase 1Q — Marketplace video draft generation: **pipeline handoff implemented**

- Added server action `createMarketplaceVideoDraft` with brand ownership, campaign state, seller consent, no-publishing policy and platform allowlist checks.
- Builds a truthful video brief from public listing details and seller-approved caption; forbids invented product claims and private contact disclosures.
- Uses the existing Human Studio pipeline: intake → AI script → renderer → submit for human approval.
- Added Generate video draft action on eligible campaign cards in Marketplace Studio.
- This invokes the existing renderer; it does not yet guarantee use of listing source photos as animated frames. Actual source-photo animation, Drive media import, voiceover language controls and multi-aspect exports remain future work.
- No automatic posting or Drive upload. No database migration.
- Spec: `docs/phase1q-marketplace-video-rendering.md`.


## Phase 1R — Real listing photo-to-video renderer: **implemented; live render validation pending**

- Added FFmpeg-based listing photo renderer with slow zoom/pan motion, crop-to-fill, title overlay, H.264 MP4 output, 30 fps and 9:16 / 1:1 / 16:9 aspect ratios.
- Supports 1–8 photos, max 8 MB each and 32 MB total. Uploads to Vercel Blob when configured.
- Marketplace Studio adds render controls and inline video preview; generated asset metadata is stored in the campaign manifest.
- Server-side image fetch is restricted to HTTPS and the Vercel public Blob / Sell Anything host allowlist, with redirects rejected, MIME/signature checks and size limits.
- Requires BLOB_READ_WRITE_TOKEN and eligible public image references. No actual render/video has been produced in this implementation session.
- This is photo animation via FFmpeg, not generative AI image-to-video. No audio, Drive upload or auto-publishing.
- Spec: `docs/phase1r-photo-to-video-renderer.md`.


## Phase 1S — Premium Listing Showcase Template Engine: **implemented; live render validation pending**

- Added reusable category-specific creative templates: Automotive Premiere, Property Signature, Luxury Atelier, Tech Focus, Food Story, Business Stockroom and Marketplace Essential.
- Renderer now adds template-specific kicker, accent, dark panel, listing title and metadata; uses the campaign's listing price and public city/district when present.
- Marketplace Studio identifies the selected template and category in the rendered video preview.
- Unknown category values safely fall back to Marketplace Essential; common category aliases are mapped in the intake action.
- No database migration. Seller consent and human-review-only publishing controls retained.
- Still pending: full structured vehicle/property feature cards, brand kits, voiceover/music, Google Drive delivery, social scheduling and an actual render validation using configured Vercel Blob credentials.
- Spec: `docs/phase1s-premium-showcase-templates.md`.


## Trend scout after YouTube's daily reset (2026-12-29): **done**

- Why it never had a result: YouTube's daily limit, shared by all our channels, was used up by the hours it ran. The 24 Dec explanation (more than 50 videos at once) was wrong or incomplete.
- Each brand is now tried once per YouTube day, starting right after the limit resets (about 08:15 UTC), and the note names the daily limit when that is the reason. The first refusal is written to the server log.
- Sell Anything tasks: the table (`prisma/sql/2026-12-29-sell-anything-tasks.sql`) is now on the live database, and "delete business" covers it.


## Marketing guide per Human Studio brand (2026-12-30): **built**

- From Vercel's marketing team template (MIT) we took the know-how, not the app: ten `mk-*` skills in `.claude/skills/`, and the idea of one agreed page per brand (what it sells, who for, claims graded by proof, words to avoid). okou-ai/okou is a hosted product; nothing in it was worth lifting.
- `apps/api/src/agents/marketing-guide.ts` and `marketing-guide-writer.ts`: the hourly manager cron suggests a guide for each Human Studio brand without one. **No writer reads it until a person saves it** on the brand page. Then captions, regenerate, reach, replies, comments and ad words follow it, and captions using a word on the avoid list are sent back to the writer once.
- Table change: `prisma/sql/2026-12-30-marketing-guide.sql` (four columns on Brand), applied to live. Test: `npm run test:marketing-guide`.

## 2026-12-30: Ads panel

- New top-menu link "Ads panel" (`/advertisements/panel`): every brand and every ad platform on one page, with brand and platform filters. Google Ads, Pinterest and TikTok are listed as "not connected yet"; only Meta has an adapter.
- `apps/api/src/advertisements/panel.service.ts`: a plain verdict per campaign (working, steady, not working, too early, stopped, off), side-by-side ads compared on clicks per view with a 95% test, recent changes, and suggestions (fix, pause, refresh, raise budget, keep the winner, promote a strong post).
- A person answers each suggestion. Answers and the "Teach the agent" notes (customers, areas, products, goal, never do) go into the ad helpers' and ad writer's prompts. Agreeing changes nothing on an ad platform. Acting alone is not built.
- The sync also reads per-ad totals (read-only) and notes on/off and budget changes. Suggestions refresh hourly after it.
- Fixed: on the ads Approvals page, Approve arrived as Reject, because React drops the pressed button's value when a form has a field named "id". A missing answer is now refused instead of counted as a no.
- SQL: `prisma/sql/2026-12-30-ads-panel.sql` (applied to live).

## 2026-12-30: One ad account shared by several brands

- Aar Jay's ad account carries Baza Boutique (BB) and Silver Boutique LK (SB). `apps/api/src/advertisements/shared-accounts.ts` sorts each campaign, with its ads and numbers, to the brand whose code its name starts with. Codes are set under Ad accounts → "Used by several brands". Unclear names (MD, WS, SB/BB) are marked "Not sorted" and never reach a brand's suggestions or ad helpers.
- The account keeps one home brand; that brand's Facebook login reads it. New ads from this app can still only use a brand's own ad account.
- Sales campaigns that sell in chat are now counted in chats started, not website purchases.
- SQL: `prisma/sql/2026-12-30-shared-ad-accounts.sql` (applied to live). Test: `npm run test:ad-sync`.

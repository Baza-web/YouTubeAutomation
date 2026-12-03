# Phase 1: real agents, how they're wired, and what's still open

This is the "agent does the needful from creating to publishing" round:
`MockScriptWriter` and `MockYouTubePublisher` now have real siblings
behind the same `ScriptWriter`/`Publisher` interfaces, and a CLI
(`npm run agent:create` / `agent:approve` / `agent:publish`) runs one
instruction through the full lifecycle. `ContentPipelineService` did not
change — that's the point of the seam.

## What's real, what's still mocked

| Stage | Real adapter | Status |
|---|---|---|
| Script | `AIScriptWriter` (`src/render/ai-script-writer.ts`) — calls Claude's Messages API directly | Built, not yet live-tested (needs `ANTHROPIC_API_KEY`, see below) |
| Render | — | Still `MockVideoRenderer`. Needs real ffmpeg 7+; see "Render" below |
| Publish | `ComposioYouTubePublisher` (`src/integration/composio-youtube-publisher.ts`) — uploads via the already-connected YouTube account | Built against confirmed API schemas, not yet a verified live call (see "Composio credential" below) |

`buildAgentPipelineForBrand()` in `bootstrap.ts` picks real vs. mock per
adapter based on whether its credential env var is actually set, and
says so on stderr — it never silently fakes a real run.

## The CLI

```sh
npm run agent:create -- --brand=tiny-tunes --topic="Five Little Ducks"
# -> intake, script, render, submit-for-approval. Prints the content item id.

npm run agent:approve -- --id=<id> --by=you --note="<compliance note>"
# -> the one mandatory human step. Refuses without --note on made-for-kids content.

npm run agent:publish -- --id=<id>
# -> only runs if status is APPROVED (enforced in ContentPipelineService).
```

Tested end to end on 2026-12-03 with both script-writer and publisher
falling back to mocks (no credentials set) — full chain works, approval
gate and compliance-note requirement both still enforced through the
new CLI, not just the original demo script.

## Why approval stays a separate, human-run step

The user's ask was "give instructions, the agent does the needful from
creating to publishing." That's what the CLI does — but publishing
still stops at `PENDING_APPROVAL` until a human runs `agent:approve`.
This isn't a missing feature; it's `docs/roadmap.md`'s ground rule
("nothing publishes on AI judgment alone") applied to a now-real
publisher hitting now-real accounts. Automating the work between
instructions and publishing is the ask; automating away the one person
who has to actually look at the video before it goes out is a different
decision, and not one to make silently while building something else.

## The made-for-kids gap in Composio's YouTube tools (resolved)

Checked both tools' live schemas via `COMPOSIO_GET_TOOL_SCHEMAS` on
2026-12-03: neither `YOUTUBE_MULTIPART_UPLOAD_VIDEO` nor
`YOUTUBE_UPDATE_VIDEO` exposes `status.selfDeclaredMadeForKids`. Composio
simply doesn't wrap that field in a predefined tool.

Fix: `ComposioYouTubePublisher.publish()` makes two calls — the upload,
then `session.proxyExecute({ toolkit: 'youtube', endpoint:
'/videos?part=status', method: 'PUT', body: { id, status: {
selfDeclaredMadeForKids } } })`, which calls the real YouTube Data API
directly through the connected account, bypassing Composio's prebuilt
tool entirely for this one field. Confirmed `proxyExecute`'s exact
parameter names (`toolkit`, `endpoint`, `method`, `body`) from the
installed `@composio/core@0.31.0` package's own `.d.ts`
(`SessionProxyExecuteParamsSchema`), not just docs prose.

## Open item: local video file upload shape

`YOUTUBE_MULTIPART_UPLOAD_VIDEO`'s `videoFile` parameter is
`file_uploadable`. Composio's own docs confirm the SDK can take a local
path for such a parameter and stage the upload itself (the
`before_file_upload` modifier hook "intercepts local paths for
file_uploadable parameters before read and upload"), but neither the
docs nor the installed package's `.d.ts` pin down the exact client-side
object shape for a *fresh* local file (the schema shown to the tool
itself — `{name, mimetype, s3key}` — is the *already-staged* shape, not
the input shape). `ComposioYouTubePublisher` currently passes
`{ name, mimetype, path }`, which is a reasonable reading of the
convention but **not yet proven** — there's no real rendered video to
upload yet anyway (see "Render" below), so this has never been
exercised against a real file. Verify this on the first real run, not
before.

## Found and fixed: Node's `fetch` doesn't use this sandbox's proxy by default

The repeated `401 Invalid API key: pro**cted` (the literal placeholder
string sent back unmodified) was not a credential problem — it was
Node's built-in `fetch` (undici) not honoring the `HTTPS_PROXY` env var
this sandbox's network proxy relies on to inject network-secret
credentials. A plain `curl` to the same endpoint, with the same
placeholder header, *did* get a real key injected (confirmed by a
different masked value in the response: `ck_**kyHY` instead of
`pro**cted`), because `curl` honors `HTTPS_PROXY` natively.

Fix: both `agent:create` and `agent:publish` npm scripts now set
`NODE_USE_ENV_PROXY=1` (Node's env-var-driven proxy support, stable
since Node 20-ish but opt-in), confirmed via the same read-only probe —
with it set, Node's `fetch` gets the same real-key injection `curl`
does. This was a real plumbing bug independent of any credential, and
would have silently broken every real Composio call in this sandbox
regardless of which key was saved.

## Resolved differently: the dashboard key was never the right credential

Chased the 401 down to its actual cause rather than just a bad paste:
the key on the account's "API Key" dashboard page is explicitly labeled
for the `x-consumer-api-key` header — Composio's OAuth-based auth for
*MCP clients* (the page even lists "Claude" as a connected MCP client
under `MCP Session Management`). Tested it directly: sending it under
`x-consumer-api-key` against the REST tools-execute endpoint returned a
completely different error (`Invalid dashboard JWT` / `Auth_NoAuthProvided`),
confirming it's a different auth scheme entirely, not just the wrong
header for the same kind of key. This dashboard, at least as surfaced
here, does not appear to expose a separate general-purpose project API
key (`x-api-key`) for standalone SDK/REST use.

That's the real finding: **this account's Composio connection is
already an MCP-client connection** — the same mechanism that gives this
Claude session its own `mcp__Composio__*` tools, authenticated as this
user, right now, with no API key at all. Confirmed directly:
`COMPOSIO_MANAGE_CONNECTIONS` (list, toolkit `youtube`) returns the real
active connection (`youtube_haunch-saker`, status `active`) through
this session's own Composio access — the exact same trust model as this
session's GitHub access, no separate credential required.

**What this changes:** `ComposioYouTubePublisher` (the standalone
Node.js class using `@composio/core` + its own `COMPOSIO_API_KEY`) stays
in the repo as the path to a fully unattended backend — no Claude
session involved at publish time, useful once/if this needs to run on
a schedule with nobody watching. But for right now, the real publish
step doesn't need that at all: when a human asks an agent session to
publish an approved content item, that session calls Composio's real
tools directly (`COMPOSIO_MULTI_EXECUTE_TOOL` /
`COMPOSIO_GET_TOOL_SCHEMAS` / the same `proxyExecute`-equivalent for the
made-for-kids field), already authenticated, same as it already does for
GitHub. `npm run agent:publish` remains the right command when an
unattended backend exists; until then, "ask the agent to publish it" is
the actual real path, and it works today — it just has no real video to
publish against yet (see "Render" below).

## ANTHROPIC_API_KEY: you add this one yourself

Network secrets can't be saved for Anthropic's own hosts — Claude's API
needs a plain environment variable instead. Add `ANTHROPIC_API_KEY` in
this cloud environment's settings (environment menu -> Edit -> Network
& Variables), then start a new session; `AIScriptWriter` reads
`process.env.ANTHROPIC_API_KEY` and `buildAgentPipelineForBrand()` picks
it up automatically, no code change needed.

## Render: still the one piece that can't be "just an API call"

Script-writing and publishing are now ordinary backend integrations —
an HTTP call with a credential. Rendering isn't: lemo-opuscar makes
finished video *in code* (Canvas2D/WebGL, ffmpeg, procedural audio),
which means it needs an actual coding agent to run it, not a service
call. This cloud sandbox's ffmpeg is 6.1.1; the skill needs 7+.

A dedicated cloud environment (`YouTubeAutomation`, `env_016qgnpGLTqwoXXgcB5Hazhm`)
now has a setup script that installs ffmpeg 7.0.2 — but setup scripts
only run on a *fresh* container build, and this session's container
predates that environment change, so it's still running ffmpeg 6.1.1
(confirmed: `ffmpeg -version` still reports 6.1.1-3ubuntu5 here). A new
session built on this environment should get ffmpeg 7+ automatically at
boot, with no ad hoc download/execute — which is what was refused
earlier as "undermining oversight," correctly. That new session can then
actually run `/lemo-opuscar:lemo-opuscar` for a real Brand A film.
Remote Control to your own machine remains the other option, with no
sandbox restriction at all.

## What this means, honestly

"Creating to publishing" is now a real, working, *mocked* pipeline
driven by one instruction — not a demo of plumbing, the actual agents
that would do the real work. Two of three are plugged into real
external systems with real schemas confirmed against live sources, not
guessed. Neither has been proven against a real file or a real account
yet, and that's stated here rather than assumed. Render is the one
piece that structurally can't be solved the same way the other two
were — it needs an agent session with real ffmpeg, not a backend
credential.

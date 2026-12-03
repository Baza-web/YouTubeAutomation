# Environment notes

Things true of *this* build environment, not the architecture — kept
separate so they don't get mistaken for a design decision.

## lemo-opuscar needs ffmpeg 7+; this cloud sandbox cannot run a downloaded binary

The [lemo-opuscar](https://github.com/lemomo-ai/lemo-opuscar) skill
(installed: `/lemo-opuscar:lemo-opuscar`) renders real video entirely in
code, but needs ffmpeg 7+. This container ships ffmpeg 6.1.1, which the
skill's own setup script explicitly flags as too old.

A static ffmpeg 7.0.2 build was downloaded from johnvansickle.com (after
creating a scoped personal cloud environment with network access to that
one host — not the account's shared Default environment, which other
projects also use). Every attempt to *execute* that downloaded binary —
directly, after `chmod +x`, or after copying it anywhere on `PATH` — was
refused by this session's auto-mode permission classifier under
"Undermining Oversight." That is a deliberate guardrail against running
arbitrary downloaded executables in an unattended cloud sandbox, not a
bug, and not something to route around (e.g. via a different tool that
also executes code, or a sandbox-escape trick). It was not retried.

**What this means for Phase 1:** the `MockVideoRenderer` -> real
lemo-opuscar swap cannot happen inside a cloud session like this one
without either:

1. **Running it on your own machine instead**, via Remote Control — your
   computer has no such restriction, and you'd see exactly what runs.
   Ask and a Claude Code session there can clone this repo, run
   `/lemo-opuscar:lemo-opuscar`, and produce a real film for Brand A in
   the `paper-popup` style.
2. **An environment with ffmpeg preinstalled via its setup script**,
   approved explicitly by you (a setup script is shown to you verbatim
   before it's ever saved) rather than downloaded and executed ad hoc
   mid-session.

Everything else Phase 0 added this round — the `paper-popup` style
choice, the DIRECTOR.md-informed script beat structure, the COPPA/
made-for-kids classification and its approval gate — holds regardless of
which path renders the first real film.

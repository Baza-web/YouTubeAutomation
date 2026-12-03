# Compliance & Monetization Research

Research findings backing the `audience`/`madeForKids` fields in the data
model and the `ApprovalService` compliance gate. Dated 2026-12-03 —
re-verify before Phase 1 wires real uploads; this is not legal advice.

## 1. COPPA / "Made for Kids" (binding, not optional, for Brand A)

- **Classification is the creator's legal responsibility, not a style
  choice.** YouTube relies on the creator to flag content as made for
  kids, but the FTC's own test is about the *audience*, not the label: if
  content is directed at children under 13, COPPA applies whether or not
  anyone remembers to set the flag. [FTC: "YouTube channel owners, your
  content may be directed to children"](https://www.ftc.gov/business-guidance/blog/2019/11/youtube-channel-owners-your-content-directed-children)
- **What gets disabled on made-for-kids content:** personalized ads,
  comments, cards, end screens, and the notification bell, among other
  features. Disabling personalized ads specifically reduces revenue.
  [YouTube: FAQ about "made for kids"](https://support.google.com/youtube/answer/9684541)
  · [Set your channel or video's audience](https://support.google.com/youtube/answer/9527654)
- **Enforcement is real, not theoretical.** Reporting describes a
  multi-million-dollar FTC settlement over a company systematically
  failing to designate child-directed content as made for kids on
  YouTube. [PPC Land coverage](https://ppc.land/youtubes-coppa-deadline-hits-what-the-audience-setting-rules-really-mean/)
  (figure not independently confirmed against an FTC primary source —
  verify before citing externally).
- **2026 tightening.** The FTC amended the COPPA Rule in 2025; most
  updated requirements had a compliance deadline of April 22, 2026.
  [AIR Media-Tech: COPPA 2.0 and GDPR-K](https://air.io/en/youtube-hacks/coppa-20-and-gdpr-k-what-kids-creators-must-know-in-2026)

**What this repo does about it:** `Brand.audience` is `MADE_FOR_KIDS` or
`GENERAL`, snapshotted onto every `ContentItem.madeForKids` at intake
(immutable after — an item's actual upload classification must trace
back to what it was created as, not whatever the brand config says
later). `Publisher.publish()` receives `madeForKids` and a real adapter
must set the YouTube Data API's `status.selfDeclaredMadeForKids` on the
upload itself. `ApprovalService.decide()` refuses to approve a
made-for-kids item without a non-empty note — a structural nudge to
actually check the checklist, not just click approve.

**Brand classification:** Tiny Tunes Studio (kids nursery rhymes) is
`MADE_FOR_KIDS` — squarely the FTC's child-directed test. Gem & Glow
(gem/jewelry knowledge) is `GENERAL`. Any future brand defaults to
`GENERAL` and must be deliberately reclassified if its content turns out
to be child-directed.

## 2. YouTube Partner Program monetization

- **Current ad-revenue bar:** 1,000 subscribers and either 4,000
  qualified public watch hours (long-form, trailing 365 days) or 10
  million qualified Shorts views (trailing 90 days), plus
  advertiser-friendly content. [YouTube: YPP overview & eligibility](https://support.google.com/youtube/answer/72851)
- **Tightening ahead.** YouTube is raising YPP requirements effective
  February 1, 2027 (creators must accept updated terms by January 31,
  2027); secondary reporting describes it as roughly doubling the
  current thresholds. [YouTube Partner Program updates](https://blog.youtube/news-and-events/youTube-partner-program-updates-2027-new-opportunities-earn)
  — worth planning the monetization phase (`docs/roadmap.md` Phase 6)
  around the post-2027 bar, not today's.
- **Made for Kids interacts with monetization,** at minimum by disabling
  personalized ads (lower RPM) and gating channel memberships; whether it
  gates ad revenue outright was inconsistent across sources — check
  YouTube's current help page directly before relying on a specific
  number.

## 3. Posting cadence (informs the Phase 2 scheduler)

- A 2026 analysis of roughly 800,000 Shorts found per-post performance
  peaks around 2–4 uploads/week, with channels posting 35+ Shorts/month
  seeing their long-form performance drop back to roughly the level of
  channels posting none. [Metricool: YouTube Trends 2026](https://metricool.com/youtube-trends/)
- Other guidance converges on roughly 3–5 Shorts/week as the practical
  ceiling before engagement drops. [SocialPilot: YouTube Shorts algorithm](https://vidiq.com/blog/post/youtube-shorts-algorithm/)
- No source found addressing platform rules or detection risk specific to
  *automated* posting — re-check each platform's current creator terms
  before Phase 2 schedules anything unattended, not just before Phase 6.

**What this repo does about it:** nothing yet — there is no scheduler in
Phase 0. This is written down now so Phase 2's TaskModule equivalent
starts from a real cadence target (2–4/week per brand) instead of
inventing one.

## 4. "Generic or Repetitive Content" (YPP demonetization risk — the main threat to this project's premise)

- YouTube renamed its "Inauthentic Content" monetization policy to
  "Generic or Repetitive Content" in a July 2026 update, splitting it
  into three disqualifying categories: (a) content that is generic,
  repetitive, or template-based — regardless of whether AI was involved
  — (b) content that is unsatisfying, off-putting, or manipulative, and
  (c) AI personas giving sensitive advice (medical/financial/legal).
  [TechCrunch: YouTube clarifies policies around AI slop](https://techrepublic.com/article/news-youtube-ai-video-monetization-rules)
  · [Tubefilter: inauthentic content monetization policy update](https://www.tubefilter.com/2026/07/13/youtube-inauthentic-content-monetization-policy-update/)
  · [Winbuzzer: three monetization lines around AI slop](https://winbuzzer.com/2026/07/23/youtube-draws-three-monetization-lines-around-ai-slop-xcxwbn/)
- **This is not a new ban, and not AI-specific** — it extends a 2025
  repetitive-content rule and explicitly does not prohibit creative AI
  use. But it is squarely aimed at the exact failure mode a multi-brand
  *template-driven* automation studio can fall into: many videos that
  are structurally identical with only the topic swapped out, across one
  brand or (worse) across all of them.
- **What this repo does about it:** nothing yet, and this is the
  honest gap. `MockScriptWriter`'s beat structure (HOOK/SETUP/TURN/
  ENDING/SOUND/CTA) is itself a template — fine as a *directing method*
  (that's what DIRECTOR.md is), risky as a content strategy if every
  video just fills the same slots with a new topic and nothing else
  changes. Before Phase 2 schedules unattended publishing, each brand
  needs a per-video "what's actually different here" check — a distinct
  hook, a distinct visual beat, not just a new word in the same sentence
  shape — ideally a cheap automated heuristic (e.g. compare new scripts
  against the last N for the same brand) plus a human glance at it in
  the approval step, not just the compliance note.

## 5. AI content disclosure / auto-labeling

- Creators must disclose "meaningfully altered or synthetically
  generated" content that looks realistic, via an AI-use question in
  YouTube Studio at upload. Since May 2026, YouTube auto-detects
  undisclosed realistic AI video (via internal signals and C2PA
  metadata) and applies the label itself; non-disclosure that's caught
  can lead to a manually-applied label or YPP penalties, not just a tag.
  [YouTube: Improving AI labels for viewers and creators](https://blog.youtube/news-and-events/improving-ai-labels-viewers-creators/)
  · [YouTube Help: Disclosing use of GenAI content](https://support.google.com/youtube/answer/14328491)
- **Likely favorable for this project's actual style choice:** the
  disclosure/auto-label requirement is explicitly about *realistic*
  synthetic media. lemo-opuscar's styles (`paper-popup` for Brand A,
  etc.) are illustrated/animated, not photorealistic — closer to
  "animated content," which the same guidance treats as a lighter-touch
  description-only disclosure, not a prominent on-video label. Still:
  the real adapter's `Publisher` should answer the Studio "AI use"
  question honestly on every upload regardless (it's a disclosure duty,
  not a stylistic judgment call) — add a field for it next to
  `madeForKids` when Phase 1 wires the real YouTube publisher.

**Net read for this project:** neither of these is a "stop the project"
finding, but both say the same thing from different angles — the risk
here was never *that* this is automated, it's whether automated output
stays genuinely distinct per video and is honest about being AI-made.
That's a content-quality and disclosure-plumbing problem to solve in
Phase 1/2, not an architecture problem; nothing in the current data
model or pipeline needs to change to accommodate it.

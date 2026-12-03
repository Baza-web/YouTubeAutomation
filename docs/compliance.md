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

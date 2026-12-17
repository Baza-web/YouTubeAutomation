# AI Studio autopilot: how every new channel makes, schedules and posts its own videos

*Written 17 December 2026. First channel: **Tavi & Mallow** (kids learning reels). The same machine is meant to run every AI Studio channel we open after it.*

## 1. The goal in one paragraph

Each AI Studio channel runs by itself. Every day it picks a lesson, writes a 10-15 second script, makes an animated clip with our saved characters, adds the words, voice and music, checks its own work, gives the video a posting slot, lets the **timing agent** move it to the best hour, and posts it to YouTube, Instagram and Facebook. The results come back the next day and decide what gets made next: sequels for hits, fewer of what flops. People only step in to switch a channel on or off, set its budget, and fix anything the checks flag.

## 2. Higgsfield or Buzzy? **Higgsfield.**

| | Higgsfield | Buzzy |
|---|---|---|
| Can our engine call it by itself (no person clicking)? | **Yes.** It has a developer API, and our code already has a Higgsfield client (`apps/api/src/render/ai-video-clip.ts`). It also has an MCP connector we already used to make test pictures. | **No public API found.** It is a browser app where you type instructions. One vendor page mentions a single user linking it through MCP; there are no official docs for that. |
| Same character in every video | Video models (Seedance, Kling) can start from a saved picture of the character, so Tavi and Mallow look the same each time. | Has character swapping inside its own editor, but only by hand. |
| Video models | Seedance 2.0 (Mini is the cheap one), Kling and others | Uses Seedance 2.0, Kling and image models inside its app |
| Cost | Credits. About 8 credits for one 8-second Seedance Mini clip, so about 10-24 per reel with retakes | Unknown; licence for commercial use must be checked (its own pages say so) |

**Why it matters:** the whole plan is "nobody clicks". A tool without an API can't be part of an automatic pipeline. Buzzy could still be handy for a person making one-off videos by hand, but not for the engine.

**What you need from Higgsfield:**
1. A paid plan with enough credits. One reel a day is about **300-720 credits a month** (typical about 450). The current balance is 0.56 credits.
2. An **API key** from Higgsfield's developer page (cloud.higgsfield.ai). It is entered once, in the site's settings, by you. Never paste it in chat. Check whether API use is billed from the same credit balance as the website plan or separately; we have not confirmed this.

## 3. The agents and what each one does

Most of these already exist and work on Human Studio today. New pieces are marked **NEW**.

| Step | Agent | What it does | Exists today? |
|---|---|---|---|
| 1 | **Planner** | Picks today's lesson from the channel's weekly rhythm (Mon opposites, Tue first words…), avoiding repeats. Learns from approvals, rejects and results. | Mostly. The idea brainstorm and idea memory exist; **NEW:** follow a weekly series calendar and the sequel rule. |
| 2 | **Script writer** | Writes the 10-15 s script in the reel formula: hook, teach ×3, "Your turn!", 2-3 s pause, "You did it!", loop. Also the title, parent caption and hashtags per platform. | Partly. A script writer exists but writes longer voice-over videos. **NEW:** the 15-second reel formula. |
| 3 | **Video maker** | Sends 1-2 short clip requests to Higgsfield, starting from the channel's saved character pictures. Waits for them and downloads them. | Partly. A text-to-video client exists but is switched off. **NEW:** start from the saved character picture, credit tracking, retry. |
| 4 | **Finisher** | Cuts the clips into one 9:16 video of at most 15 s. Adds the one huge word, voice, the series jingle, the held "pause" frame (costs no credits) and a last frame that matches the first so the loop is smooth. | Partly. Our free ffmpeg renderer already adds text, voice and music. **NEW:** the kids reel layout. |
| 5 | **Quality agent** | Looks at frames from the finished video and checks the list in section 6: right colour and count, five fingers, characters look like themselves, nothing unsafe, word spelled right, length ≤ 15 s. Fails → one retake → still fails → parked for a person, never posted. | Partly. The "Manager" reviewer checks text today. **NEW:** checking the video frames, with a strict kids checklist. |
| 6 | **Auto-scheduler** | Gives every video that passed a posting day (for example one per day per channel), marks it "approved by autopilot", and keeps a small stock of 2-3 days ahead so a bad day doesn't leave a gap. | **NEW.** It replaces the person pressing "Approve" for channels that have autopilot switched on. |
| 7 | **Timing agent** | Moves each scheduled video to the best hour for each platform, using published research plus the account's own numbers, and keeps the gap between posts. Already runs every hour. | **Yes**, works today for Human Studio. It only ever changes *when*, never *whether*. |
| 8 | **Publisher** | At the scheduled time posts to YouTube (Made for Kids on), Instagram and Facebook. Holds YouTube uploads past the daily limit. TikTok stays "by hand" (copy caption, download, mark posted). | **Yes**, runs every 5 minutes. |
| 9 | **Duplicate watch** | Makes sure one video is posted once per platform, never several times. | **Yes.** |
| 10 | **Results tracker** | Reads each video's numbers about a day after posting. Hits (3× the channel's normal) get a sequel within 7 days; a series with 4 weak videos in a row is paused and replaced. | Partly. The timing agent already measures posts. **NEW:** feed the results back to the planner. |

```mermaid
flowchart LR
  P[Planner] --> S[Script writer] --> V[Video maker<br/>Higgsfield] --> F[Finisher<br/>our ffmpeg] --> Q{Quality agent}
  Q -- pass --> A[Auto-scheduler] --> T[Timing agent<br/>best hour] --> U[Publisher<br/>YouTube · IG · FB]
  Q -- fail twice --> H[Parked for a person]
  U --> R[Results tracker] --> P
```

**How "auto schedule" and "timing" fit together (your question):** the auto-scheduler decides *which day* each video goes out and gives the go-ahead to post. The timing agent then picks *the best hour* on that day for each platform. When the time comes, the publisher posts it. So the auto-scheduler is what gives permission to auto-post, and the timing agent only fine-tunes the hour. This is exactly how Human Studio already works after a person approves; autopilot just does the approving.

## 4. Safety rails (these come with autopilot, they are not optional)

1. **Autopilot switch per channel.** Off by default. One button turns a channel's autopilot on or off, and a pause stops all its posting at once.
2. **Credit caps.** A daily and a monthly Higgsfield credit limit per channel. When a cap is reached the channel stops making videos and tells you. It never overspends.
3. **Posts-per-day cap** per channel (start with 1).
4. **Review window.** Every autopilot video sits in the app's schedule for a set time before it posts, so anyone can watch it and pull it. **Recommended: 12 hours for the first two weeks, then 2 hours.**
5. **Training wheels.** The first **10 videos** of every new channel still need one tap "Approve" from a person. Autopilot takes over only after that, once we have seen the characters and quality are right.
6. **Never post when unsure.** If the quality agent can't confirm a check, the video is parked, not posted.
7. **Everything is logged** in "Who did what": which agent made, checked, scheduled, moved and posted each video.
8. Existing rules stay: brand isolation, the YouTube daily limit, duplicate watch, Drive files never touched, kids videos always Made for Kids.

**Note:** until now, every AI Studio video needed a person to press Approve. Autopilot changes that, but only for channels where you switch it on, the same way the "Auto Post" brands already work.

## 5. Opening a new channel (the factory)

Once Tavi & Mallow works, every new channel follows the same five steps on the site:

1. **Create the channel in AI Studio:** name, niche, audience (kids or general), platforms, time zone.
2. **Pick or write its playbook:** weekly series, look rules, voice, music style. Kids channels start from the Tavi & Mallow playbook.
3. **Make the cast once:** the engine generates the character pictures and a character sheet. A person picks the best ones, and they're saved for every future video.
4. **Connect accounts:** YouTube, Instagram, Facebook (TikTok by hand).
5. **Set autopilot:** posts per day, credit caps and review window. After the 10 training-wheel videos, autopilot runs.

A new channel should take about an hour of a person's time to set up, then minutes per week to watch.

## 5b. One reel, six languages (decided 17 December 2026)

Tavi & Mallow launches on **six YouTube channels**, one per language. Each video is made **once** (Higgsfield credits are spent once), then the engine makes six language versions and posts each on its own channel.

| Channel | Language | Posting time zone (timing agent) | On-screen font |
|---|---|---|---|
| Tavi & Mallow (main) | English | the brand's current setting | Baloo 2 |
| Tavi & Mallow Español | Spanish | America/Mexico_City | Baloo 2 |
| Tavi & Mallow Português | Portuguese (Brazil) | America/Sao_Paulo | Baloo 2 |
| Tavi & Mallow Hindi | Hindi | Asia/Kolkata | Baloo 2 (has Devanagari) |
| Tavi & Mallow Indonesia | Indonesian | Asia/Jakarta | Baloo 2 |
| Tavi & Mallow Arabic | Arabic (right to left) | Asia/Riyadh | Baloo Bhaijaan 2 |

**How it runs:** the English brand is the master. Every reel that passes the quality check is translated (script, voice, the one big word, "Your turn!" / "You did it!", title, caption, hashtags), voiced in that language, and rendered as a new version that goes into that language brand's own queue. From there each channel's own auto-scheduler, timing agent (in that country's time zone) and publisher take over, exactly like the master.

**Rules:**
- Each language brand is a separate AI Studio brand with its own YouTube connection, Made for Kids on.
- A native speaker checks the first few videos of each language (words, voice, catchphrases) before that channel's autopilot starts. The 10 training-wheel videos apply per channel.
- Translations for each language are normal localisation. The same language is never posted on two channels.
- Instagram and Facebook stay English (and possibly Spanish) at first; the other languages are YouTube only.
- Check that "Tavi" and "Mallow" mean nothing odd in each language.

**Created on the live site (17 December 2026):** five empty AI Studio brands, slugs `tavi-mallow-es`, `tavi-mallow-pt`, `tavi-mallow-hi`, `tavi-mallow-id`, `tavi-mallow-ar`. Each is Made for Kids, YouTube only, `kids-bright` style, with the time zone above. They have no moodboard on purpose, so the daily brainstorm skips them until the language-versions step feeds them. No accounts are connected yet.

**NEW engine pieces:** a link from each language brand to the master brand, plus a "language versions" step (translate, voice, re-render the words in the right font and direction) between the quality agent and the auto-scheduler.

## 6. The quality checklist (what the quality agent checks on every video)

1. **Accurate:** right colour, count, word and spelling; five fingers on every paw; the number of objects matches the number said.
2. **One idea**, said three times and shown on screen.
3. **The pause is there** (2-3 seconds, with the ear-cup).
4. **Calm:** 3 cuts at most, no flashing, steady volume.
5. **Logical and safe:** nothing morphs, and nothing unsafe even in the background (roads, water, climbing, hot things).
6. **On-model:** Tavi has the aqua scarf; Mallow has the bell on its coral ribbon; nothing extra.
7. **Original:** no other show's names, characters or songs.
8. **Honest title and cover**, with 3-5 relevant hashtags.
9. **Made for Kids = Yes** on YouTube, and no "subscribe" or "comment" aimed at children.
10. **A parent line** in the caption.
11. **Length 10-15 s**, 9:16, clean file with no other app's watermark.

## 7. Launching Tavi & Mallow

**Already done (17 December 2026):** the AI Studio brand "Hello Bobo" is renamed **Tavi & Mallow**. Its look notes and content pillars now describe the new cast and series. The web address stays `/brands/tiny-tunes` so the existing connection isn't broken. Its 20 old waiting videos are untouched; reject them or press Reshuffle when convenient.

**What you do:**
1. Create the YouTube channel **Tavi & Mallow** (handle @TaviAndMallow, if free). Set the channel to "Made for kids" in YouTube Studio.
2. On the brand page, connect that new YouTube channel. Later, add Instagram and Facebook.
3. Get the Higgsfield plan and API key (section 2), and enter the key in the site's settings yourself.
4. Quick checks before going public: handle free on all platforms, a trademark search, and that "Tavi" and "Mallow" mean nothing odd in other languages.

**What I build, in order** (each step is tested and shown to you before the next):

| Phase | What | How we check it | Credits |
|---|---|---|---|
| 1 | Save the cast: generate Tavi, Mallow and a "together" picture; you pick the best | You approve the pictures | about 10-20 for pictures |
| 2 | Kids reel maker: Higgsfield clip from the saved picture + our finisher (word, voice, jingle, pause, loop), max 15 s | One real test reel, made only after your OK; you watch it | about 16 |
| 3 | Quality agent that watches the frames | Test on good and deliberately wrong reels | none (uses Claude) |
| 4 | Autopilot: auto-scheduler + switch + caps + review window + training wheels, wired into the existing timing agent and publisher | Local tests, then live with autopilot **off**, then the 10 training-wheel reels | per reel |
| 5 | Results → planner: sequels for hits, pause weak series; a dashboard of channels showing credits used, posts and views | After the first 2 weeks of posts | none |

## 8. Cost and time

- **Higgsfield:** about 10-24 credits per reel; about 300-720 a month per channel at one reel a day.
- **Our own work:** finishing, voice, timing and posting run on our existing servers at no extra cost.
- **Music:** original jingles. One set per series, reused with new words over them.
- **People:** about an hour to set up each channel. During training wheels, a few minutes a day to approve. After that, a weekly look at results.

## 9. Decisions for you

1. Use **Higgsfield** for the engine (recommended), and get a plan plus an API key.
2. The safety rails in section 4, especially **training wheels (10 videos)** and the **12-hour review window** at first.
3. **Posting pace:** one reel a day per channel to start.
4. **Go-ahead to build Phase 1** (save the cast). It needs about 10-20 Higgsfield credits, so it waits for credits and your OK.

Detailed research behind the channel: [`kids-channel/trends/`](kids-channel/trends/). The cast, look, 30-day plan and first five scripts: [`kids-channel/trends/characters-and-plan.md`](kids-channel/trends/characters-and-plan.md).

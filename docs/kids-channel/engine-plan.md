# Engine plan: making "Bobo" kids reels automatically

Status: **plan only, nothing built yet.** Written 2026-12-17 from a read of the code. Every reel still needs the owner's approval before it posts.

## 1. What already exists and can be reused

- **Higgsfield client** — `apps/api/src/render/ai-video-clip.ts`: fixed model list (Seedance 2.0 Mini default, lines 39-45), `id:secret` key check (81-85), kids-safe prompt branch (148-163), submit with an `Idempotency-Key` (226-241), polling and `hf:` resume (254-283), error mapping for out-of-credits and `nsfw` (242-273).
- **Pipeline** — `apps/api/src/pipeline/pipeline.service.ts`: AI-clip slot in `render()` (177-207); cost line on the activity trail (233); `madeForKids` copied onto each item (85, 104); locked `publish()` (279-314) and `publishToAllEnabled()` (450-462); `retryPublish` only runs when an APPROVED decision exists (429).
- **Approval gate** — `apps/api/src/approval/approval.service.ts`: made-for-kids approvals need a note (81-86, 138-142). `decideForDestinations` (126-243) turns one approval into APPROVED copies for YouTube, Instagram Reel and Facebook Reel. That is the right fan-out for this channel. `publishToAllEnabled` is for Auto Post only.
- **Made for Kids on YouTube** — `apps/api/src/integration/composio-youtube-publisher.ts:159-181` sets `selfDeclaredMadeForKids` with a status PUT and raises `UploadedButIncompleteError` if that fails.
- **Schema** — `apps/api/prisma/schema.prisma`: `Brand.audience` (74), `useAiVideo` (87), `contentMode` (123), `enabledPlatforms` (129); `Moodboard.referenceImageUrls` (271, a plain URL list); `MusicTrack` (50-59, account-wide, stored in Blob); `ContentItem.madeForKids` (429), `aiVideoRequestId` (435).
- **15-second renderer** — `polishDriveClip` in `apps/api/src/render/drive-clip-polish.ts:255` (options 95-125) takes a real song file, `maxSeconds` and large whole-clip text. `clip-parts.ts` `buildJoinFilter` joins two clips. `library-music.ts:40` loads a song. Do **not** use `FfmpegVideoRenderer` for this: its length follows the TTS track (`ffmpeg-video-renderer.ts:329-330`), so it can't hold a 15-second limit.
- **Idea writer** — `apps/api/src/render/ai-idea-generator.ts` already adds a kids-safety block (52, 72).
- **Paid-switch UI** — `setAiVideo` (`apps/web/app/actions.ts:919-933`), `useAiClip` (1270), the "tick to agree to paid clips" check on Reshuffle (1409-1416), and the `AiVideoSkill` card (`apps/web/app/brand-engine.tsx:2656-2698`).

## 2. What is missing

- **Image-to-video from Bobo's reference picture.** The client only calls `POST {base}/{model}/text-to-video`. Higgsfield's model catalogue (read for free on 2026-12-17) shows `seedance_2_0_mini` accepts `start_image` and up to 9 `image_references` (for keeping a character the same), 4-15 seconds, 480p/720p, and `generate_audio`. **Unconfirmed:** the developer API path, the field name, and whether it takes a public https URL or needs an upload first. Check Higgsfield's API docs, or make one paid test call, before writing code.
- **Character pictures per brand.** New `CharacterReference` table (brand, name, description, Blob URL under `characters/<accountId>/`, isDefault).
- **A "kids reel" content type capped at 15 seconds.** `contentMode: "KIDS_REEL"`, plus a writer that returns title, caption, one song line, on-screen words and 1-2 shot prompts of 5-8 seconds.
- **Sung audio.** The current voice (msedge-tts) can't sing. Options, best first:
  1. The owner uploads finished song files (own recordings or commissioned) through the existing music upload, with lyrics, so the on-screen words match. Lowest licence risk.
  2. Public-domain nursery-rhyme melodies in a new recording. The melody is free; existing recordings are not.
  3. AI music services (Suno, Udio, ElevenLabs Music, Higgsfield audio). Commercial rights depend on the plan and terms have changed; risk of Content ID claims. The owner must check each service's terms.
  4. Seedance's own `generate_audio` — no control over lyrics, not recommended.
- **A per-brand spending cap.** None today. Reshuffle-fill runs every 5 minutes and tops AI Studio up to 20 waiting videos (`ai-studio-reshuffle.ts:8, 130-172`). With paid clips on, that could order about 20 paid clips at once. Add daily and monthly caps and an `AiGenerationCharge` ledger, checked inside `generateAiVideoClip` before any new order (collecting a clip already ordered is never blocked).
- **AI label on YouTube.** Uploads use Composio `YOUTUBE_MULTIPART_UPLOAD_VIDEO`, which has no status fields. Add `containsSyntheticMedia` to the existing status PUT (line 167). **Verify** the field name and that the Composio proxy accepts it. Instagram/Facebook: no known field in our publishers (**unconfirmed**).
- **Made-for-Kids locks.** A brand can only be KIDS_REEL if its audience is MADE_FOR_KIDS, and that stays locked. The YouTube publisher refuses a KIDS_REEL item with `madeForKids` false. The approval card shows a short checklist: AI label, original character, song licence.

## 3. Build order (small steps, each shippable)

| # | Step | Risk |
|---|---|---|
| 1 | Spending ledger + daily/monthly caps inside `ai-video-clip.ts`. Ship first; it also protects the existing AI video switch. | Low |
| 2 | Image-to-video client with the reference picture (same polling and resume). Needs one paid test call first. | High (endpoint unconfirmed) |
| 3 | Character pictures: table, upload, card in AI Studio, owner-uploaded only, brand-scoped. | Low |
| 4 | KIDS_REEL mode + writer (title, caption, song line, on-screen words, 1-2 shots, ≤ 15 s). | Medium |
| 5 | Kids-reel renderer: join 1-2 clips, add the song, big text, cover frame, 9:16, ≤ 15 s. | Medium (serverless time) |
| 6 | Songs library per brand with lyrics and a licence note; refuse songs with no licence note. | Low |
| 7 | AI-label and Made-for-Kids guards in the publishers and logs. | Medium (field unconfirmed) |
| 8 | Scheduling: 1-2 reels a day (not 20); review card ticks YouTube, Instagram Reel, Facebook Reel by default. | Low |
| 9 | UI: kids-reel card with character, songs, "N of M clips used today" and cap editor; every action checks the owner. | Low |

Each step gets its own tests.

## 4. Cost (Seedance 2.0 Mini)

Studio price: 8 credits for one silent 8-second 720p vertical clip (PROGRESS.md). Whether the developer API bills the same is **unconfirmed**.

| | 1 clip per reel | 2 clips per reel |
|---|---|---|
| Per reel | 8 credits | 16 credits |
| 1 reel a day, 30 days | 240 | 480 |
| 2 reels a day, 30 days | 480 | 960 |

Add 25-50% for redone clips. Suggested starting caps: 4 clips a day, 100 a month.

## 5. Questions for the owner

1. Will you add the Higgsfield developer API key and approve one paid test call to confirm image-to-video?
2. Where will the songs come from (own/commissioned recordings, an AI music service and which plan, or public-domain melodies)? Who holds the licence?
3. Daily and monthly credit caps, and which Higgsfield plan?
4. 1 clip or 2 clips per reel?
5. OK that Made for Kids turns off comments, personalised ads and the notification bell on YouTube?
6. Post to Instagram and Facebook too? They have no made-for-kids setting and don't allow under-13 users, so the accounts would be aimed at parents.
7. Confirm Bobo is fully original (not a lookalike of Dumbo, Elmer or any other character).
8. Should captions also say the video is AI-made?

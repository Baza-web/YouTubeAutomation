---
name: yt-edit
description: >-
  Turn a raw recording's transcript into an edit decision list - dead air,
  filler cues and retakes, with timecodes. Use for "edit this", "cut the
  dead space", "tighten this video", "I rambled", or any request to shorten
  footage from a transcript.
---

# yt-edit

An edit decision list from a timestamped transcript. It prints the cuts. You apply them.

```bash
python3 deadair.py transcript.srt              # srt, vtt or whisper json
python3 deadair.py transcript.srt --floor 0.35 --json
```

No transcript yet? Ask for one, or produce one first - `whisper`, `faster-whisper`, or the caption
track YouTube generates on an unlisted upload all work. Do not guess at timings.

## What it finds

- **DEAD** - gaps longer than the floor, trimmed from the MIDDLE so both sides keep a breath.
  Cutting flush against speech is what makes a tightened take sound gasping.
- **FILLER** - cues that are nothing but "um", "so yeah", "basically".
- **REPEAT** - a sentence restarted. Compared against the last cue that was actually speech, not
  the literal previous cue, because most retakes have an "um" between the two attempts.

## What it will not do

It does not touch media. It has no opinion about your B-roll. A 40% cut on the report is a 40% cut
of SPEECH, and if the video has a long silent demo in it that number is wrong - check the report
against the footage before you trust the runtime at the bottom.

## The gate

Nothing here publishes. This skill writes and you publish. Every output ends in a block the user
copies, and the last line of every run is the question: **ship it, or change it?**

## House rules for this project (Baza YouTube Automation)

Added on install (2026-12-13). Where these differ from the text above, these win.

- **This project's YouTube work:** Shorts (vertical, usually under a minute) for several brands,
  made in AI Studio, Human Studio (the owner's own Drive clips) and Auto Post. Each video's YouTube
  title is `ContentItem.topic`; the on-screen hook line is `ContentItem.hookOverlay`; the post text
  is `ContentItem.caption`; AI Studio scripts are in `ContentItem.scriptText`.
- **Voice file:** there is no `~/.claude/youtube/voice.md` here and you must not ask for one.
  Get the voice from the brand itself: its niche, audience and moodboard (Brand and Moodboard rows,
  read-only), and from its recent approved titles and captions. `youtube-agent/voice-template.md`
  shows what a voice profile covers.
- **Never invent a fact.** No made-up numbers, prices, gem or metal details, results or sources. The
  title checker likes numbers; add one only if it is true and the owner gave it.
- **Made for kids:** for brands marked MADE_FOR_KIDS, follow docs/compliance.md. No fear, stakes or
  "you will lose" hooks for children, whatever a hook formula or score suggests.
- **Nothing is published, approved or changed by you.** Never approve, reject, publish, schedule,
  edit or delete a real item, and never touch the owner's Google Drive. Suggestions go back as text
  for the owner to use. The app's own approval step stays the only way anything goes out.
- **Read-only data.** Database reads only. Never sign in to the owner's YouTube or other accounts,
  and never send the owner's email or any secret anywhere.
- **The Python tools** only read the files you give them; run them with `python3 -I`, on copies in a
  scratch folder, never on files inside the repository's app code.

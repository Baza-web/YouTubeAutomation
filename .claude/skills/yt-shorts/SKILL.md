---
name: yt-shorts
description: >-
  Find the Shorts hiding inside a long video and write them, using the
  transcript to pick self-contained moments. Use for "cut this into shorts",
  "clip this", "repurpose this video", "what should I clip".
---

# yt-shorts

A Short cut out of a long video is not a clip of the best moment. It is a moment that **survives
without the video around it**, which is a much smaller set.

## Picking

Read the transcript and find spans of 20-55 seconds where all three are true:

1. It opens on a complete thought. If the first sentence needs the previous minute, it is not a Short.
2. There is a turn in it - a claim, then something that complicates or proves it.
3. It ends on a line, not a trail-off.

Rank the candidates and show the user the top five with their timecodes and first line, so they can
reject one without reading the whole transcript.

## Writing each one

- **A NEW first line.** The long video's line assumes context this viewer does not have. Write the
  replacement and run it through `../yt-script/hookscore.py`.
- **On-screen text for the first two seconds**, different words from the spoken line.
- **A loop point**: what the last line sets up so the first line answers it.
- Vertical framing note - what gets cropped out of a 16:9 frame and whether that matters.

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

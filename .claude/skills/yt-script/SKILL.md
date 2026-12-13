---
name: yt-script
description: >-
  Write a YouTube video script from a raw idea - hook options off 21
  formulas, scored, then the full spoken script with the retention beats
  marked. Use whenever the user wants a video script, a hook, an opening
  line, "what should I say", "write my next video", or is about to record
  and does not have the first fifteen seconds yet.
---

# yt-script

One idea into a script somebody finishes.

Two tools live in this folder and both actually run. Use them. Do not eyeball the hook.

```bash
python3 hookscore.py hooks.txt              # rank your hook options
python3 hookscore.py --hook "one line"      # score a single one
```

## Before you write

1. Read `~/.claude/youtube/voice.md` if it exists. That is the user's voice profile: how they talk
   on camera, the words they never use, who they are talking to, what they will not claim. If it
   does not exist, ask for **three of their own videos**, read or transcribe them, infer the voice,
   and write the file. A script in the wrong voice is worse than no script, because they have to
   read it out loud.
2. Never invent a number, a result or a source. If a figure would strengthen it and you do not have
   one, ask for it or write the line without it.

## The shape

**The first 15 seconds is the whole job.** It does three things or the video leaks: confirm the
click the title promised, open a question the viewer cannot close, and prove the payoff exists.

1. **Hook.** Write FIVE against [the 21 formulas](hooks.json), run them through `hookscore.py`,
   keep the top two, and show the user both with their scores. Never hand over one hook.
2. **The turn** (0:15-0:45). Say what the video is going to do, in one sentence, and start doing it.
   No channel intro, no "before we get started", no subscribe pitch. Those are the single most
   common cause of the 0:30 cliff.
3. **The body.** One idea per beat. Mark each beat with what is ON SCREEN, not just what is said -
   a talking head with nothing to look at is a podcast.
4. **The payoff.** Deliver the thing the hook promised, explicitly, and say that you are delivering
   it: "that is the prompt, it is in the description".
5. **The close.** One ask. Not three.

## What to hand back

- the two best hooks with their scored panels
- the script, beat by beat, with `[ON SCREEN: ...]` on every beat
- the runtime estimate at 150 words per minute
- one line naming which formula the winning hook used and why it fits this idea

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

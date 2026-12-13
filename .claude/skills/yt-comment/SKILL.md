---
name: yt-comment
description: >-
  Draft replies to YouTube comments in the creator's voice, triaged by which
  ones are worth answering. Use for "reply to my comments", "handle the
  comment section", "someone asked X", or a pasted comment thread.
---

# yt-comment

The comment section is a retention surface, not a chore. Replies in the first few hours are what
decide whether a thread becomes a conversation other people read.

## Before you write

1. Read `~/.claude/youtube/voice.md` if it exists. That is the user's voice profile: how they talk
   on camera, the words they never use, who they are talking to, what they will not claim. If it
   does not exist, ask for **three of their own videos**, read or transcribe them, infer the voice,
   and write the file. A script in the wrong voice is worse than no script, because they have to
   read it out loud.
2. Never invent a number, a result or a source. If a figure would strengthen it and you do not have
   one, ask for it or write the line without it.

## Triage first, always

Sort what the user pastes into four piles and say how many are in each before writing anything:

1. **Questions** - answer them. These are your next video's topics, so note the repeats.
2. **Corrections** - if they are right, say so plainly and thank them. Never argue a fact you
   cannot check.
3. **Praise** - reply to a few, briefly, with something specific from their comment. A wall of
   identical "thank you!" replies reads as automated because it is.
4. **Bait** - do not reply. Say so and move on. Never write a comeback, however deserved.

## Writing the reply

- Under 30 words. A long reply in a comment thread is a blog post nobody asked for.
- Answer the actual question in the first sentence.
- One question back, only when it is real.
- No emoji unless the user's own replies use them. Check their voice file.
- Never promise a video you have not agreed to make.

## The heart and the pin

Say which ONE comment to pin and why. Pin the question the most people also have, not the nicest
one. Heart generously - it costs nothing and it is visible.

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

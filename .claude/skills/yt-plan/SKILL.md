---
name: yt-plan
description: >-
  Plan a week or a month of YouTube uploads - what to post, when, and in
  what order, sized to the creator's actual capacity. Use for "plan my
  week", "content calendar", "what should I post", "I have no idea what to
  make next".
---

# yt-plan

A plan that does not fit the week is a list of regrets. Ask two questions before writing anything:
**how many hours do you actually have**, and **what is already half-made**.

## Before you write

1. Read `~/.claude/youtube/voice.md` if it exists. That is the user's voice profile: how they talk
   on camera, the words they never use, who they are talking to, what they will not claim. If it
   does not exist, ask for **three of their own videos**, read or transcribe them, infer the voice,
   and write the file. A script in the wrong voice is worse than no script, because they have to
   read it out loud.
2. Never invent a number, a result or a source. If a figure would strengthen it and you do not have
   one, ask for it or write the line without it.

## The shape of a week

- **One anchor.** The video the week is for. It gets the most time and it goes out on the day the
  channel's own analytics say is best - ask for that, do not assume Tuesday.
- **One cheap one.** Built from something that exists: a clip, a reaction, a follow-up to the
  comment that got the most replies last week.
- **Shorts from the anchor.** Three, cut from the long video, not written separately. `/yt-shorts`
  finds them.

Three uploads on a seven-day week, not seven. A plan that posts daily is not a plan anyone
recognises, and the empty days are what make the filled ones survive a bad week.

## What to hand back

A table: day, format, working title, the one sentence it promises, and what already exists for it.
Then the honest line at the bottom - how many hours this costs, and what to drop first if the week
goes wrong.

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

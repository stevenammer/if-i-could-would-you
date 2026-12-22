# Bright Beginnings: a field guide to the pig that played as a black rectangle

*Updated December 17, 2026. Written with AI help, in my voice, from [Issue 5](issues/issue-05.md) and my [production notes](process/how-issue-5-was-made.md). The timing, counts and failures below are my own account of the build.*

## The short version

My wife asked me to make a kids' book come alive for her preschool project. So I took L. Leslie Brooke's 1904 *The Story of the Three Little Pigs*, a public-domain scan from the Library of Congress, and turned it into an animated, captioned read-aloud with AI agents. New money spent: zero.

[Watch it next to the original pages](https://if-i-could-issue-5.netlify.app/watch/), or [download the book and read-aloud](https://github.com/stevenammer/if-i-could-would-you/releases/tag/bright-beginnings-three-little-pigs).

## Who did what

I directed it and reviewed everything. Flow colored fifteen of the line drawings and animated nine moments. Coding agents handled the cutouts, timing, captions and sound. Saying "one app made it" would be shorter. It would also teach you nothing about how it actually got made.

I picked an old book on purpose. When you can put the original page next to the new version, you can point at what went wrong. If a pig has a pink head and a white body, you don't need a debate about how smart the AI is. You need somebody to check the pig.

## What broke

**Eleven scenes waiting in line.** About six and a half hours in, the loop was still polishing one scene while eleven others sat untouched. Nobody told it the whole movie mattered more than one perfect shot. So I changed the plan: rough cut of the entire book first. Ugly, sure. But it existed, and you can't judge timing or an ending you've never seen.

**The black rectangle.** One export played on my phone as sound over a black screen. The file rendered fine. If "done" means the file exists, it was done. If "done" means a kid can watch it, I'd just made a very labor-intensive audiobook.

**The small stuff.** Subtitles jumped backward between words. Sound effects got buried under the narration. None of that is hard to fix once you describe it exactly. "Make the multimedia experience better" would still be in meetings.

**The quota that looked like a crash.** One usage limit made the loop think the job had died, and it stopped. The expensive model is great as a reviewer, but it can't review anything if the cheap scheduler reads its absence as the end of the world.

## What it cost

The production notes count 296 cycles, 95 Codex jobs, 166 video-project commits and 35 full versions over about two days. That's not a measure of quality, and it won't tell you how long your project takes. The zero dollars means subscriptions I already paid for, free tiers and included credits. The laptop time and the quotas were very real.

## What to take from it

1. Make the whole story visible early, even if it's rough.
2. Give your reviewer something real to look at, with the timing and sound together.
3. Put the thing on your audience's actual device before you fall in love with shot number one.

## Receipts

- [How Issue 5 was made](https://github.com/stevenammer/if-i-could-would-you/blob/0ca513d33296506d2758ae239b58d200c8717e8f/process/how-issue-5-was-made.md): source choice, failures, counts and what "zero new spend" covers.
- [Issue 5 as published](https://github.com/stevenammer/if-i-could-would-you/blob/0ca513d33296506d2758ae239b58d200c8717e8f/issues/issue-05.md)
- [Watch page and build replay source](https://github.com/stevenammer/if-i-could-would-you/tree/0ca513d33296506d2758ae239b58d200c8717e8f/explainers/issue-5-five-minutes)

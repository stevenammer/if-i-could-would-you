# If I Could, Would You?

New here? The [field guide](FIELD_GUIDE.md) tells the story in plain English: what I built, what broke, and where to check me. The [Bright Beginnings field guide](BRIGHT_BEGINNINGS_FIELD_GUIDE.md) follows the animated book from rough cut to phone playback.

A weekly newsletter where I find out what I can do with AI, then find out if I can teach it in a way that inspires other people to try.

**[Read and subscribe on LinkedIn](https://www.linkedin.com/newsletters/if-i-could-would-you%3F-7521263683642056705/)**

I'm not in IT. I have an associate's degree that took me ten years and fifteen years on phone sales floors. I started taking AI seriously about a year ago, and I'm learning in public, so some of this is rough on purpose. If you're an expert and I'm steering people wrong, please tell me.

This repo is the workshop behind the newsletter. The newsletter is where you read it. This is where you can take it apart.

## What's here

| Folder | What it is |
|---|---|
| [`issues/`](issues) | Newsletter issues and their artwork. |
| [`prompts/`](prompts) | The Voice Workshop prompt from Issue 1, ready to copy, as markdown, PDF and Word. |
| [`sites/`](sites) | The Voice Workshop Prompt web page, source and build script, ready to host yourself. Live at [if-i-could-would-you.netlify.app](https://if-i-could-would-you.netlify.app). |
| [`explainers/`](explainers) | The interactive explainers: "what happens when you hit Send" from Issue 2 ([live](https://if-i-could-issue-2.netlify.app/send-button/)), plus the animation behind it, the drag-and-drop loop explainer from Issue 3 ([live](https://if-i-could-issue-3.netlify.app/loop/)), and from Issue 4 the Context Vision Quest ([live](https://if-i-could-issue-4.netlify.app/)), where you interview with an AI to build a context file, and a short [Wispr Flow guide](https://if-i-could-issue-4.netlify.app/wispr-flow-guide/). From Issue 5, "Be me for five minutes," a replay of the real build session ([live](https://if-i-could-issue-5.netlify.app/)), and the finished video next to the 1904 book it came from ([watch](https://if-i-could-issue-5.netlify.app/watch/)). |
| [`process/`](process) | How an issue actually gets made, including an AI first draft for an issue I ended up scrapping, and the AI's own list of what it couldn't verify. |
| [`coming-next/`](coming-next) | An earlier idea for Issue 3 (context management) that I parked. Unfinished and labeled that way. |
| [`covers/`](covers) | The cover art. |

## The issues

1. [Issue 1](issues/issue-01.md), October 28, 2026. Can I outsource the thing that's most me, my writing? ([on LinkedIn](https://www.linkedin.com/pulse/i-could-would-you-steven-ammer-kj0ne)) Or try [the Voice Workshop Prompt](https://if-i-could-would-you.netlify.app/), this issue's prompt on its own page.
2. [Issue 2](issues/issue-02.md), November 4, 2026. Back to basics: what actually happens when you hit Send. ([on LinkedIn](https://www.linkedin.com/pulse/i-could-would-you-issue-2-steven-ammer-yzz5e))
3. [Issue 3](issues/issue-03.md), November 11, 2026. The Loop: a loop is a circle with an off ramp, my 2014 college code, and what happens when you put an AI in one. ([on LinkedIn](https://www.linkedin.com/pulse/i-could-would-you-issue-3-steven-ammer-i0ane))
4. [Issue 4](issues/issue-04.md), November 19, 2026. Context Management: make your AI a master context file, and a poisoned agent toolkit. ([on LinkedIn](https://www.linkedin.com/pulse/i-could-would-you-issue-4-context-management-steven-ammer-wfmoe/))
5. [Issue 5](issues/issue-05.md), November 25, 2026. Bright Beginnings: my wife asked me to make a kids' book come alive, so I animated a 1904 public-domain picture book with AI agents for $0 of new spend. ([on LinkedIn](https://www.linkedin.com/pulse/i-could-would-you-issue-5-bright-beginnings-steven-ammer-npbue/)) How it was made: [process/how-issue-5-was-made.md](process/how-issue-5-was-made.md).

6. [Issue 6](issues/issue-06.md), Security. Read it [on LinkedIn](https://www.linkedin.com/pulse/i-could-would-you-issue-6-security-steven-ammer-txqne), play [Choose Your Own Adventure](https://stevenammer.github.io/if-i-could-would-you/), or open the [reader audit prompt](https://stevenammer.github.io/if-i-could-would-you/audit/).
7. [Issue 7](issues/issue-07.md), Moonshot. [Make somebody a present](https://if-i-could-issue-7.netlify.app/) or [revisit the first six issues](https://if-i-could-issue-7.netlify.app/learn/).

## Bright Beginnings

[Download The Three Little Pigs](https://github.com/stevenammer/if-i-could-would-you/releases/tag/bright-beginnings-three-little-pigs), an original illustrated adaptation with an offline reader, landscape PDF, and captioned read-aloud.

## Original sales enablement

[Read about my original sales enablement work](docs/original-sales-enablement.md), including the weekly coaching tips, supervisor handbook, and five-day Week 4 program.

## Connected projects

I build most of this with AI agents. I write the specs, try to break what comes back, and decide what's safe to ship. These are the other places that shows up:

- [E.F.F.O.R.T.](https://github.com/stevenammer/effort-demo): an interactive walkthrough of my thought-capture app, plus a [case study](https://github.com/stevenammer/effort-demo/blob/main/docs/CASE_STUDY.md) of how I try to break my own specs.
- [See it. Spec it. Send it.](https://github.com/stevenammer/see-spec-send): a free, open-source way for any organization to fix the problems everyone already knows about with AI. Being built in public.
- [Interview Coach](https://github.com/stevenammer/interview-coach): an open-source app for practicing interviews with AI feedback.
- [Before the Vibes](https://github.com/stevenammer/before-the-vibes): my C assignments from 2013 and 2014, bugs and all, with an honest review.
- [The Reluctant Salesman](https://github.com/stevenammer/reluctant-salesman): the weekly tips, newsletters and training program I wrote at Bluegreen in 2017 and 2018.
- [Local agents experiment](https://github.com/stevenammer/local-agents-experiment): can a free or local model do the coding while the expensive one only thinks.
- [Routing model surgery](https://github.com/stevenammer/routing-model-surgery): trying to edit one decision inside a small model, and publishing the zeros.
- [Voice agent reserve study](https://github.com/stevenammer/voice-agent-reserve-study): a fix for dead air on a voice agent that worked, and callers still didn't notice.

## Use it

Want to host your own copy of the pages? [docs/DEPLOY.md](docs/DEPLOY.md) has the two-minute version.

Take the prompts and the writing. Remix them, teach with them, argue with them. The writing is CC BY 4.0, which means give me credit and say if you changed it. The code is MIT. See [LICENSE](LICENSE).

If you try the Issue 1 challenge, I'd love to see what you get. Post it in the comments on LinkedIn, or open a discussion here.

## More of my work

This is one of ten public projects. The [field guide to my profile](https://github.com/stevenammer/stevenammer/blob/main/FIELD_GUIDE.md) shows how they fit together.

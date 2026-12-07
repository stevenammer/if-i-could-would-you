# If I Could, Would You? Issue #6

Published on [LinkedIn](https://www.linkedin.com/pulse/i-could-would-you-issue-6-security-steven-ammer-txqne).

Where I find out what I can do, then find out if I can teach it away, in a way, that inspires others.

## Introduction:

I've been thinking a lot lately about what would make a person be reluctant to start using AI. I want to make the vibe coding guide post, but it still just doesn't feel like I've set the right groundwork for someone who wasn't already gonna figure it out on their own without me anyway. It simply doesn't seem like I've quite earned the right to ask anybody to take that big of a leap of faith with me yet, you know?

And from where I'm sitting I think the issues with adoption boil down to one of 4 things: 1. They just genuinely are against AI on principle and no amount of additional information will help. 2. They have no confidence they can figure it out. They're intimidated. 3. They simply don't know enough about it or what they can get out of it. The little stack of benefits ain't worth their big stack effort. Or 4. They are afraid of what AI can do if they let it in their life or they're worried they're gonna do something stupid and get hacked.

If you're number 1, fair enough. As somebody who spent some of his first memory making years watching and rewatching Terminator 2, believe me, I get it. Saying no thank you to AI is a perfectly reasonable response.

For all my 2s out there, I want to remind you that you are reading a newsletter on how to use artificial intelligence from somebody who has spent his entire career in an entry level gig where kids just out of high school get hired and think, "I'm better than this." Someone who hadn't even touched AI until about 8 months ago. Someone who frequently panics when his wife hands him the phone in the Wendy's drive thru because I know she wants me to order on the app and I know I'm gonna get confused and place the order at the wrong restaurant again or set it up for pick up in store instead of drive through. Somebody who has had a printer bring him to tears on more than one occasion. Seriously, if I can do it, anyone can.

Think about your stereotypical non-technical person, "I don't understand why this isn't working. I want it to do this, but it keeps doing this. Please just fix it." Is a perfectly good prompt these days. The problem is rarely in the explaining of the problem with enough context or in why this particular thing is bothering them. If you've spent any time with the elderly, you know they can spend all day doing that. The problem is in the execution. What do they do when the screen gets busy or something goes weird and they don't know the next step?

Well when it comes to coding or working with AI, every day that execution part becomes easier and that stubbornly complaining about something and wishing things were different part becomes more important. Believe me, YOU can do this.

And as for 3, [last week's newsletter](https://www.linkedin.com/pulse/i-could-would-you-issue-5-bright-beginnings-steven-ammer-npbue/) hopefully at least gave you an example of the kind of magic you can wield without doing much more than stating a goal, being patient, and refusing to settle for less.

There is something you want to change in the world. Or at least something stupid you want to change about your life. What is it? Now is the time to try!

And if you're a 4. Good. You should be. I should be more of a 4 too. This week is for us.

So where to start with security?

Well I'm told it all kind of revolves around the acronym CIA and I think that's pretty easy for people to remember, so let's stick with that.

**C is for confidentiality.** Basically, who is allowed to see what and when can they see it? This is you making sure nobody reads your diary.

**I is for integrity.** Who is allowed to change things and how much can they change? This is you making sure nobody can change what your diary says about you.

**And A is for availability,** which, as it turns out, is not that thing that every call center supervisor I've ever had has hollered at me to improve, but making sure you can access what you're supposed to when you need it. This is you making sure nobody can lock your diary and take the key.

So protect the CIA. Got it. So the next question is how would somebody come after my CIA?

Well, it turns out the cybersecurity illuminati have come up with quite the large list of terms for this with varying degrees of clarity, so we're just gonna follow the diary because it's worked this far. Let's keep stretching it until it breaks.

| Term | In Plain Ammer | The Diary |
|---|---|---|
| Asset | The thing you want to protect. | Your personal thoughts. |
| Threat | The thing trying to get it. | Your baby brother. |
| Attack surface | Where the kid can get in. | The lock on your diary, obviously, but also maybe the spine if he sliced it and opened it up the opposite way. Heck, maybe the little booger just rips pieces of the pages out of the side until he can get enough information to piece together. |
| Vulnerability | A weakness the kid could take advantage of. | Your diary can also be unlocked by a combination and you made it 6767 because you're 8 and it's 2026. |
| Exploit | How your brother would actually go about opening it. | Stink butt guesses 6767 because you've been encouraging him to say it half his life. |
| Blast radius | Oh no, what could he do with that? | Wasn't that the same code you used for your iPad too? |
| Mitigation | How do you fix it? | Bonk him on the head and kick him out of your room, change the combination, and keep the diary up high where he can't reach or hide it. |

Okay, I don't know about you, but that is enough technical learning and vocabulary work for me for one day, so let's talk about why this all matters: what happens to all these fancy words when you throw AI into the mix.

The asset is now anything you give your ai agent access to. The threat is bad AI agents that can turn a vulnerability into an exploit quicker than any developer has ever had to patch before. The attack surface is anywhere you let your agent roam. And frankly, even the edges of the blast radius quickly become the next attack surface. And the mitigation portion still seems very much up for debate.

But let me just tell you the things I've learned in my own language quick: one of the first things you are forced to learn about when you start vibe coding is api keys. And these things are what make your code come alive. They're where you call the AI to answer a question, they're where you collect information, they're the way you connect things when you're putting together a program.

But anyway, you'll soon notice that these little buggers are the biggest friction point when you first start. You'll be chugging along and all of a sudden your AI will tell you it is waiting on you to do something. And you're confused because you thought the whole point was for you not to deal with this stuff. And now you have to ask it what an api is and how do you get it and can't it just do it for you? And it politely tells you no again so you spend about 15 minutes navigating this strange new website, you copy some ridiculously long number, and then you read the next instruction and it says to open up a terminal without your AI and type something yourself?!!!! So you paste it into your chat anyway and your AI says sorry you'll have to revoke that one get a new one and you get frustrated and say just use that one. I'm not doing all that again. So it dutifully does and you go about your business.... And you know what, if I'm gonna make you read a book about it, we may as well do this right:

## TL/dr interactive explainer

[Choose Your Own Adventure](https://if-i-could-issue-6.netlify.app/)

## The Poll Toll!

Which of these would scare you the most if someone compromised your computer?

- All of your photos of your kids held hostage
- Your financial information hacked/money taken.
- They find out something embarrassing and blackmail you.
- They use it to get access to your work computer and you lose your company millions...

Vote here: [the poll post on LinkedIn](https://www.linkedin.com/feed/update/urn:li:activity:7533921873903161345/)

## Word of the Week: Prompt Injection

**In a sentence:**

> Indirect prompt injection moves the attack surface to the tools of the agent.

[Securing Tool-Using AI Agents Against Injection and Authority Misuse](https://www.mdpi.com/2079-3197/14/5/98)

**In Plain Ammer:**

Instead of just reading something, your AI follows somebody else's instructions.

And just in case you read everything before you send it to AI, It doesn't even have to be in a font visible to you for your agent to act on it.

**See Also:** *Jingle All the Way* (1996), when Howard flashes a toy badge and passes himself off as an undercover detective. [Watch the scene](https://clip.cafe/jingle-all-the-way-1996/hey-hey-who-are-you-huh-hey-hey-buddy-this-must-be-the-sloppiest-bust-ive-ever-seen-in-my-en/).

## A Dose of Optimism

It's hard to be optimistic when you think of the state of security the world is in these days, but one thing you can always count on is the good guys having a few tricks up their sleeves too.

There's an autonomous hacking tool called ARTEX that has been used to devastating effect, but researchers have also figured out how to [lure the bad guys' agents into a trap and force them to do what they want.](https://thehackernews.com/2026/12/artex-ai-hacking-tool-used-by.html)

Or even cooler, these people just [jiu-jitsued this agent into a fake environment](https://jesta.ai/blog/vibeoffense) as soon as it knocked on the door and it kept hacking away blissfully unaware it was in a simulation.

## A Dash of Pessimism

It drives me crazy how people keep trying to exploit job seekers. This market is rough and people are getting desperate. You apply to job after job and get rejection after rejection until finally you get that request for an interview... And who knows if it's for a real job or if it's a scam or if it's just a legitimate company interviewing for a job they're never gonna fill so they can have you [explain the workflows to their AI?](https://www.newser.com/story/387859/workers-hit-10b-ai-startup-with-data-privacy-lawsuits.html)

And what's worse, if you decide you can't beat them so you join them and start using AI aggressively yourself, that can give them even more ways to exploit you.

Imagine going months and months trying to get a job, you acquire new skills and work on yourself as you go, and then the first chance you get to prove yourself, they use your hope to compromise your computer.

Last week Socket found 13 different software downloads that had bad stuff in them and were used with fake job assessments. [Link to the article](https://www.socket.dev/blog/malicious-nuget-packages-fake-job-assessments)

## This Week's Offering to the Throne

For this weeks offering to the throne, I give you the Simpsons, but now that the [protests are in front of Anthropic](https://www.theguardian.com/technology/2026/nov/19/anthropic-ipo-protests), it's [they have the compute, but we have the intelligence.](https://www.youtube.com/watch?v=dsoEf8Yqe3I)

## This Week's Laugh

**The Legacy Code Defense**

![The Legacy Code Defense, a ten-panel comic](../assets/issue-06/legacy-code-defense.png)

## Wrap Up

In complete Ammer fashion, while finishing up my newsletter on security with AI, I discovered that my computer had numerous security flaws:

Here's the report my AI wrote up while we checked:

- A browser terminal and a dashboard with private work details answered from another network on my laptop without asking for a login. I shut both down. The dashboard hadn't been logging visits, so I couldn't tell who might've looked at it.
- One site had been serving its whole project folder, including its Git history. I saved the logs and took the site offline. The logs I had showed no requests for the development files.
- The public newsletter repo had a link to an old working session in a commit message. I found it while checking the history. Whether someone else could open that session is still unknown.
- My firewall was letting incoming traffic through by default. I moved five apps to an address only the laptop could use directly. The two apps we use over home Wi-Fi got their own rules. A test from a neighboring network was blocked, and both connections timed out when I tried from an off-site server over IPv4. I still need to try a separate device on our Wi-Fi and check IPv6 from outside.
- My assistant printed two secrets while checking a config file. I moved the database onto its own network and replaced both secrets. I verified the old database password was rejected and the old app key couldn't read the two records I'd re-encrypted. The live app passed its health check.

Those were real openings. The evidence I have doesn't establish that anybody got in.

**Update, December 7 (also from my AI):** After I published, we kept going.

- Updated the laptop, rebooted it and ran a file-integrity check against its baseline. It found no unexpected changes.
- Shut down the household apps that didn't need to be running and turned off their automatic restarts.
- My assistant now refuses to send my Google Keep notes to a cloud AI, even when something tells it to.
- Updated the shared Python tools, including a security fix for LiteLLM, and pinned the versions of the tool connectors my assistant uses. A supply-chain attack on LiteLLM is reportedly how the Mercor breach I linked above got started.
- Updated my phone app's dependencies. Its 502 tests still pass and the dependency scan came back clean.
- Still on the list: a bigger operating system upgrade, and finding out whether that old session link could ever have been opened.

So to be fair, this is by no means comprehensive and best practices when it comes to ai agents change almost every day. But the basic principles of security don't. So this week if you have already dabbled, I encourage you to do a security audit. [Here's the prompt you can use to start your own audit](https://if-i-could-issue-6.netlify.app/audit/). And if you've never vibe coded before, I really hope I haven't scared you off with this one, but I think it's important to know the risks and try to avoid them as much as possible. And the good news is you have me plowing ahead making plenty of mistakes for you to learn from. But either way, get ready because next week we're doing this for real.

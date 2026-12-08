# Issue 7 builder: where it stands (Dec 8, 2 PM ET)

The builder is two layers. A wrapper (See, Spec, Approve, Try, Give, with hard spending caps and a locked sandbox for the result) and an engine behind it (an open-source coding agent, OpenHands, running in a locked container).

## Done and checked
- **The spending caps are proved, not just tested.** A Lean 4 proof shows no cap can be passed under any order of operations. Writing that proof found a real bug the tests had missed (an expired reservation could still be charged). It's fixed, and the proof now holds with no conditions.
- **The engine builds real things.** One real build went all the way through: spec, safety check, approval, the agent planning and writing files, one automatic fix round, preview and download. It cost about 12 cents and took about 3 minutes.
- **Hidden acceptance tests.** A separate agent writes tests from the contract before the code exists, and the builder never sees them. They've caught bugs the builders' own tests didn't: a script hidden inside an SVG with a namespace prefix, a decoy credential from another run not tripping the alarm, a status page showing the wrong job, and an old approval still working after the spec changed.
- **Tripwires.** Decoy credentials inside and outside the sandbox. Touching one stops the run and every other build until it's cleared.

## Since this morning
- **Bring your own context.** Readers can drop in what they already worked out in other AI chats: pasted text or files (txt, md, docx, pdf and more), up to 10 sources. See reads it, keeps what's settled with quotes, and only asks what's genuinely still open. In a test, a full brief cut the questions from 27 to 2. Whatever they don't spend getting ready stays in their budget for the build.
- **Export at any point.** One free button gives you everything so far, plus a ready prompt to take it into any other AI and bring the answer back.
- **Two engines, head to head.** OpenHands and OpenCode each built five real gifts. Both passed every check; OpenHands was a hair cheaper and didn't spoil a surprise reveal, so it stays the default. Real cost of the whole comparison: $1.61.
- **Hidden tests:** about 680 across five suites, written before the code each time. They caught real bugs again today, including a test that could pass when nothing ran at all.

## The plan for the next 24 hours: ship the whole thing
- The agent engine gets a dedicated server of its own. Nothing else runs on it, so a problem there can't reach anything else.
- Still to do: two small regressions from merging, mutation testing, a written security review, one real build through the live setup, a red team against the real engine, and my own read of every word readers see.

## The sandbox lesson
The first sandbox escape tests "passed" when the container never started at all. A test that can pass because nothing ran proves nothing. Once they were made to fail on that, they found three real setup bugs. All three are fixed. The container now runs as a normal non-root user, nothing is left world-writable, and the limits (no network, no host files, memory, process count, no other run's gateway) are proved inside a container that really started.

## Next
A head-to-head of two open-source agents, mutation testing, and hosting.

## Test corrections
When a hidden test asks for something the contract doesn't, or reads output wrong, it gets fixed only with my OK, and the change is logged. Seven so far today.

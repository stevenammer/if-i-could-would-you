# Issue 7 builder: where it stands (Dec 8, 6:30 PM ET)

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
- **Bigger than a gift builder now.** The newsletter becomes the course: every published issue readable in a study format I already built for another project (flashcards, quizzes, spaced repetition, progress kept on your device, no account, no AI calls). Then a free playable example, a guided first build with tips on the real buttons, and a coach debrief afterward that points you to the lesson you need. Every card quotes its issue word for word, or the build rejects it.
- **The agent engine gets its own server.** Everything else that lived on it was archived (every file checksummed, restore steps written) and stopped, so a problem there can't reach anything else.
- **Free compute did real work today.** Gemini read the whole codebase in one pass and wrote the security review for $0, and found one real issue (fixed). Groq drafted hostile test inputs in seconds. Meta's Muse wrote five pieces of code and tests, plus a first pass on every word readers see. Every piece was read and tested here before use.
- **Hidden tests now at about 740,** in seven suites, each written before its code. Still to do: fixes from the newest suite, the real red-team run, one real build end to end on the live setup, and my own read and sign-off.

## Dec 9, overnight
- **The worker branch passes every hidden suite it owns:** the original builder suite (306), the engine (214), hosting (19), the head-to-head (27) and the adaptive files and imports suite (45). Two tests were corrected with my OK: uploads max out at 6 MB because the host won't take bigger, and the button now says "It's okay to send".
- **Mutation tests on the money code:** breaking the ledger on purpose, the tests now catch 90.7% of the breaks, up from 82.2%. Meta's Muse wrote them, free.
- **The learning loop is in a gate-fix cycle.** The builder can't see the hidden tests, so each round it gets only what failed. Three rounds in, a "star game" debrief was being stripped because the filter thought "star" was a rating, and the free gift page redirected to a frame with nothing in it. Both fixed. Four tests left, plus two things the fixes broke.
- **I put my whole Bluegreen training library on GitHub** as reluctant-salesman: 31 tips, the handbook, Week 4, 32 newsletters, the floor tools and the sizzle sheets. Coworkers' names and weekly sales boards are removed. A privacy sweep by Muse caught a pasted sales board and six names my script missed, and found my handbook had published as an empty file. All fixed.
- **Decided:** comments and forks from See / Spec / Send come after launch. Gemini put the safe version at about 45 focused hours.

## The sandbox lesson
The first sandbox escape tests "passed" when the container never started at all. A test that can pass because nothing ran proves nothing. Once they were made to fail on that, they found three real setup bugs. All three are fixed. The container now runs as a normal non-root user, nothing is left world-writable, and the limits (no network, no host files, memory, process count, no other run's gateway) are proved inside a container that really started.

## Next
A head-to-head of two open-source agents, mutation testing, and hosting.

## Test corrections
When a hidden test asks for something the contract doesn't, or reads output wrong, it gets fixed only with my OK, and the change is logged. Seven so far today.

# Issue 7 builder: where it stands (Dec 8, 10:45 AM ET)

The builder is two layers. A wrapper (See, Spec, Approve, Try, Give, with hard spending caps and a locked sandbox for the result) and an engine behind it (an open-source coding agent, OpenHands, running in a locked container).

## Done and checked
- **The spending caps are proved, not just tested.** A Lean 4 proof shows no cap can be passed under any order of operations. Writing that proof found a real bug the tests had missed (an expired reservation could still be charged). It's fixed, and the proof now holds with no conditions.
- **The engine builds real things.** One real build went all the way through: spec, safety check, approval, the agent planning and writing files, one automatic fix round, preview and download. It cost about 12 cents and took about 3 minutes.
- **Hidden acceptance tests.** A separate agent writes tests from the contract before the code exists, and the builder never sees them. They've caught bugs the builders' own tests didn't: a script hidden inside an SVG with a namespace prefix, a decoy credential from another run not tripping the alarm, a status page showing the wrong job, and an old approval still working after the spec changed.
- **Tripwires.** Decoy credentials inside and outside the sandbox. Touching one stops the run and every other build until it's cleared.

## Gates today: all green
All three sets of hidden tests pass on the same code: 582 tests, 0 failures.
- **Wrapper:** 306 of 306, in Chromium, Firefox and WebKit.
- **Stage budgets:** 57 of 57. That's a capped See (the full question set plus a file you keep), a capped Spec (a structured plan plus a file you can take to other chats and paste feedback back from), bounded searches, and a Send page where you pick fast or careful and set your own budget each turn.
- **Engine:** 219 of 219, including the sandbox escape tests in a real container.

## The sandbox lesson
The first sandbox escape tests "passed" when the container never started at all. A test that can pass because nothing ran proves nothing. Once they were made to fail on that, they found three real setup bugs. All three are fixed. The container now runs as a normal non-root user, nothing is left world-writable, and the limits (no network, no host files, memory, process count, no other run's gateway) are proved inside a container that really started.

## Next
A head-to-head of two open-source agents, mutation testing, and hosting.

## Test corrections
When a hidden test asks for something the contract doesn't, or reads output wrong, it gets fixed only with my OK, and the change is logged. Seven so far today.

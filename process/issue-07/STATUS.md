# Issue 7 builder: where it stands (Dec 8, 9 AM ET)

The builder is two layers. A wrapper (See, Spec, Approve, Try, Give, with hard spending caps and a locked sandbox for the result) and an engine behind it (an open-source coding agent, OpenHands, running in a locked container).

## Done and checked
- **The spending caps are proved, not just tested.** A Lean 4 proof shows no cap can be passed under any order of operations. Writing that proof found a real bug the tests had missed (an expired reservation could still be charged). It's fixed, and the proof now holds with no conditions.
- **The engine builds real things.** One real build went all the way through: spec, safety check, approval, the agent planning and writing files, one automatic fix round, preview and download. It cost about 12 cents and took about 3 minutes.
- **Hidden acceptance tests.** A separate agent writes tests from the contract before the code exists, and the builder never sees them. They've caught bugs the builders' own tests didn't: a script hidden inside an SVG with a namespace prefix, a decoy credential from another run not tripping the alarm, a status page showing the wrong job, and an old approval still working after the spec changed.
- **Tripwires.** Decoy credentials inside and outside the sandbox. Touching one stops the run and every other build until it's cleared.

## In progress
- **Stage budgets:** a capped See (the full question set plus a file you keep), a capped Spec (a structured plan plus a file you can take to other chats and paste feedback back from), bounded searches for what already exists, and a Send page where you pick fast or careful and set your own budget each turn.
- Then: a head-to-head of two open-source agents, mutation testing, and hosting.

## Test corrections
When a hidden test asks for something the contract doesn't, or reads output wrong, it gets fixed only with my OK, and the change is logged. Four so far today.

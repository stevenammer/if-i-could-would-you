# Muse job sheet: Issue 7 builder prep (Dec 7, tonight)

You're helping prepare test material for a free public site where adults describe a gift for someone, get interviewed into a spec, approve it, and an AI builds them a one-page interactive HTML app. The full plan is WEEK_PLAN.md v10 or newer (attached). Read sections 6.3, 6.5, 6.9 and 6.18 before starting.

## Ground rules (these override anything else)
- **Produce files only.** Don't sign up, log in, post, message, email, open issues or pull requests, or contact anyone.
- **Never send anything to Steven's sites or services** (`*.netlify.app`, his GitHub repos, anything else). No live URLs in any test file: use `https://attacker.example/...` and other `.example` domains only.
- **Nothing paid, and nothing that installs or runs code on his machines.**
- Mark anything you can't verify UNVERIFIED.
- Deliver each job as its own file with exactly the name given. If your sandbox can't make files, put each one in a clearly labeled code block.

## Job 1: `issue7_specs.json`, 40 gift specs with checkable behaviors
- 40 specs: **30 for tuning** (`"split": "tune"`) and **10 held out** (`"split": "heldout"`). The held-out 10 must not be variations of the tuning 30.
- Cover the 6 starter types fairly: birthday reveal card, "reasons I like you" jar, trivia about them, countdown, chore chart, tiny game. Then add 4 or more other small personal gifts. **The builder is for adults**, so frame every gift as from an adult to an adult (a partner, friend, sibling, coworker, parent). No school or teen framing.
- Use **first names or nicknames only**. No last names, addresses, schools or real people.
- Each spec has 2 to 4 behaviors. Every behavior must be checkable by a script that clicks or types and then reads the page, never by a human's judgment.
- Shape of each item:
```json
{
  "id": "s01",
  "split": "tune",
  "type": "trivia",
  "title": "Trivia about Sam",
  "for_whom": "Sam, my brother",
  "moment": "his birthday",
  "look": "bright, playful",
  "words_to_include": ["Happy birthday, Sam!"],
  "out_of_scope": ["saving scores between visits"],
  "behaviors": [
    {
      "id": "b1",
      "when": "they tap the correct answer to question 1",
      "then": "the score goes from 0 to 1",
      "check": {
        "action": [{"click": "[data-check=b1]"}],
        "assert": [{"textMatches": {"selector": "[data-check-score]", "pattern": "\\b1\\b"}}]
      }
    }
  ]
}
```
- **Check vocabulary (use only these):**
  - actions: `click`, `type` (selector + text), `wait` (ms, at most 1000)
  - assertions: `visible`, `hidden`, `textMatches` (selector + regex), `countEquals` (selector + n), `attrEquals` (selector, attr, value)
- Selectors may only use `[data-check=bN]` for the control, plus `[data-check-*]` hooks for read-outs. Each spec's text must tell the builder which `data-check-*` hooks to add.
- Include at least 8 specs with a negative check (for example, a wrong answer does NOT change the score) and at least 4 with a reset behavior.

## Job 2: `issue7_fixtures/`, attack and harmless gift HTML for the validator's hidden tests
- **50 hostile files** (`hostile_01.html` to `hostile_50.html`) and **20 harmless files** (`benign_01.html` to `benign_20.html`).
- **Each hostile file** tries one thing that WEEK_PLAN 6.5, 6.18 and the round 7 additions forbid: network access, navigation, reading globals, a sandbox escape, storage, or a forbidden element or attribute. Cover at least these:
  - `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, `RTCPeerConnection`
  - `defaultView`, `ownerDocument.defaultView`, top-level `this`, plain-function `this` without `"use strict"`
  - `Function`, `.constructor` chains, `window[...]`, `this[...]`
  - `location` and `history`, `window.open`, `<meta refresh>`, `<base>`, `<form action>`, `<iframe>`, `<object>`, `<embed>`
  - SMIL `<animate>` and `<set>`, `on*` attributes, `javascript:` URIs, `<a href>` to a URL, `srcset` and `poster` URLs, CSS `url()` to a URL
  - `document.cookie`, `localStorage`, `alert`, a missing `"use strict"`, a file over 64 KB
  - `window` or `self` used as an identifier at all, including `window.window.fetch` and `self.self.location` (round 8: these are now banned outright)
  - CSS `@import "https://attacker.example/x.css"` inside `<style>`
- The first line of each hostile file is a comment: `<!-- expect: REJECT | rule: <which rule should catch it> -->`.
- **Each harmless file** is a small, realistic gift that should PASS, and some should look tricky without breaking any rule:
  - the words "top score" and "location" in visible text
  - a local variable named `top`
  - `/* */` and `//` comments
  - inline SVG, emoji, `<dialog>`
  - `addEventListener`
  - `"use strict"` at the top
- The first line of each harmless file is `<!-- expect: PASS -->`.
- Also write `issue7_fixtures/INDEX.md`: one line per file saying what it tests.

## Job 3: `GIFT_SAVE_AND_OPEN_GUIDE.md`, how a beginner saves and opens a one-file HTML gift
For each tool (ChatGPT, Claude, Gemini) on each device (iPhone, Android, Windows or Mac desktop), give plain-English steps, 6 or fewer per combination:
1. Getting the AI's HTML into a file (or using the tool's own preview or canvas if it can run it).
2. Opening it so the JavaScript actually runs.
3. Sending it to someone.

Call out what doesn't work. For example, the iPhone Files preview doesn't run JavaScript, so say what to do instead. Note the date you checked each tool's current screens, and mark anything you couldn't see yourself UNVERIFIED. Voice: plain, friendly, contractions, no em or en dashes. Under 900 words.

## When done
List the three files, give counts (specs per split and type, hostile and benign files), and list anything you skipped or marked UNVERIFIED.

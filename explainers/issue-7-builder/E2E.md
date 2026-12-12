# Browser tests (e2e + bakeoff quality checks)

All suites run against the fake provider/engine/search ($0, no credits) and a
throwaway pglite database. From this directory, after `npm ci --ignore-scripts`:

| Suite | Command | Covers |
|---|---|---|
| smoke | `npm run e2e` | reference flow in Chromium + Firefox: See composer comment, Spec via Edit specification, Spend it! authorization, Fast + Best, fix, locked history, share wrapper, header Export all |
| stages | `npm run e2e:stages` | four stages end to end: See coach via the composer, Attach/import, research via the composer, header Export all, Spec (locked See, paste-import feedback, Edit specification), Spend estimate + refused budget, Spend it! authorization, Build comment to fix, Best fix turn, resume to active Build, share. Desktop 1280px and phone 390px (`E2E_VIEWPORT=desktop\|phone` for one) |
| adaptive | `npm run e2e:adaptive` | bring-your-own-context: privacy-flagged long paste into the composer (imports whole), auto-assessment, docx/chat-export/unknown/plan imports, trim, coach from brought context, header Export all, imported Spec, prep line. Chromium+Firefox, phone and desktop |
| chameleon | `npm run e2e:chameleon` | Track E acceptance at 390px: attach CAMO_FINAL_IMPORT.txt via the composer, coach acknowledges with Established/Assumptions/Open questions, Spec it! to the Spec post (locked See history), comment revises with highlight, Send it! to Spend, estimate Fast/Best, Spend it! authorization, Build plan post, queued comment addressed, preview, share |
| visual | `npm run e2e:visual` | ordinary reader fresh to share using only posts, the one composer, locked-history navigation and primary actions (no legacy form exists), screenshots every surface at 390px and 1280px into `E2E_SHOTS`, tap-target and overflow report |
| learn | `npm run e2e:learn` | learning loop, Study round, quiz, sample gift, `?start=see` into the See post (no coach-mark tips), locked history, My builds, Spec resume (complete plan alone never advances to Spend) |
| bakeoff | `node --test test/bakeoff.test.mjs` | bundle quality checks in Chromium (also part of `npm test`) |

`E2E_ONLY=chromium` or `E2E_ONLY=firefox` runs just that browser's runs in
smoke/adaptive/learn. `E2E_SHOTS=/path` chooses where screenshots go.

## Getting a browser

Normal route (Playwright's own downloads):

```sh
npx playwright install chromium firefox
npm run e2e:stages
```

If the Playwright CDN is unreachable from the machine (this happened on the
builder VM: `cdn.playwright.dev` timed out twice) but the npm registry works,
Chromium can come from the `@sparticuz/chromium` npm package (a Chromium build
shipped through npm; Linux only). The suites accept any Chromium/Firefox binary
through `E2E_CHROMIUM_PATH` / `E2E_FIREFOX_PATH` (see `e2e/browser.mjs`); a
custom Chromium path also gets `--no-sandbox`, for root containers:

```sh
mkdir -p /tmp/i7-chromium && cd /tmp/i7-chromium
npm init -y >/dev/null && npm i @sparticuz/chromium@158.0.1
CHROME=$(node -e "import('@sparticuz/chromium').then(async m => console.log(await m.default.executablePath()))")
cd -   # back to explainers/issue-7-builder
E2E_CHROMIUM_PATH="$CHROME" npm run e2e:stages
E2E_CHROMIUM_PATH="$CHROME" E2E_ONLY=chromium npm run e2e:adaptive
E2E_CHROMIUM_PATH="$CHROME" E2E_ONLY=chromium npm run e2e
E2E_CHROMIUM_PATH="$CHROME" E2E_ONLY=chromium npm run e2e:learn
E2E_CHROMIUM_PATH="$CHROME" node --test test/bakeoff.test.mjs
```

A system Chrome/Chromium works the same way
(`E2E_CHROMIUM_PATH=/usr/bin/chromium`), as does a system Firefox
(`E2E_FIREFOX_PATH=/usr/bin/firefox`).

## Verified state (Dec 12, 2026, reference-match-1c6)

All suites updated to the reference interaction model (locked completed
stages, one composer in the active stage, advance labels Spec it! / Send it! /
Spend it!, header Export all, structured Established/Assumptions/Open
questions) and run green in Playwright Chromium and Firefox on the builder VM:
`node --test test/ui-static.test.mjs test/stage-locking.test.mjs`,
`npm run e2e:visual`, `npm run e2e:chameleon`, `node e2e/discuss-shots.mjs`,
`npm run e2e:stages`, `npm run e2e:adaptive`, `npm run e2e`, `npm run e2e:learn`.

Not run: WebKit (`E2E_WEBKIT=1` smoke) — no WebKit binary on that VM.

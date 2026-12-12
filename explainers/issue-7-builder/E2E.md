# Browser tests (e2e + bakeoff quality checks)

All suites run against the fake provider/engine/search ($0, no credits) and a
throwaway pglite database. From this directory, after `npm ci --ignore-scripts`:

| Suite | Command | Covers |
|---|---|---|
| smoke | `npm run e2e` | fixed-spec flow, both skins, Fast + Best, fix/revert, share wrapper, download |
| stages | `npm run e2e:stages` | four stages end to end: See coach via the thread composer, Attach/import, Spec, Spend estimate + refused budget, Build comment to fix, Best turn, resume, share. Desktop 1280px and phone 390px (`E2E_VIEWPORT=desktop\|phone` for one) |
| adaptive | `npm run e2e:adaptive` | bring-your-own-context: privacy-flagged paste, auto-assessment, docx/chat-export/unknown/plan imports, trim, coach from brought context, export, imported Spec, prep line. Chromium+Firefox, both skins; Chromium/forum at 390px |
| chameleon | `npm run e2e:chameleon` | Track E acceptance at 390px: attach CAMO_FINAL_IMPORT.txt via the composer, coach acknowledges, Spec post with assumptions, comment revises with highlight, Spend estimate Fast/Best, authorize, Build plan post, queued comment addressed, preview, share |
| visual | `npm run e2e:visual` | ordinary reader fresh to share using only posts, composer and primary actions (never a collapsed form), screenshots every surface at 390px and 1280px into `E2E_SHOTS`, tap-target and overflow report |
| learn | `npm run e2e:learn` | learning loop, Study round, quiz, sample gift, `?start=see`, My builds |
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

## Verified state (Dec 11, 2026, track-a)

Run in real Chromium 158.0.8127.0 via `@sparticuz/chromium@158.0.1` on the
builder VM, all green: stages (desktop + 390px), adaptive Chromium (forum
390px + terminal desktop), smoke Chromium (forum +fix/revert, terminal, forum
Best, terminal Best), learn Chromium, bakeoff 14/14.

Not run there: every Firefox run (adaptive forum/terminal, smoke
forum/terminal/Best, learn image loop) and WebKit (`E2E_WEBKIT=1` smoke) —
no Firefox/WebKit binary was obtainable on that VM. On a machine with
Playwright's downloads installed, the unfiltered commands above run them:

```sh
npx playwright install chromium firefox webkit
npm run e2e:adaptive
npm run e2e
E2E_WEBKIT=1 npm run e2e
npm run e2e:learn
```

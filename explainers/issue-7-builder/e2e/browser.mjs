// How the browser suites find a browser. By default Playwright's own downloaded
// browsers are used (`npx playwright install chromium firefox`). On a machine where
// that download cannot happen (no route to the Playwright CDN) but a Chromium or
// Firefox binary exists some other way (a system install, or the @sparticuz/chromium
// npm package, which ships a Chromium build through the npm registry), point the
// suites at it:
//
//   E2E_CHROMIUM_PATH=/path/to/chromium node e2e/stages.mjs
//   E2E_FIREFOX_PATH=/path/to/firefox   node e2e/adaptive.mjs
//
// A custom Chromium path also gets --no-sandbox, because the environments that need
// a custom path (containers running as root) are exactly where Chromium's sandbox
// cannot start. Nothing else changes: same suites, same assertions. See E2E.md.
export function launchOptions(name) {
  const executablePath = process.env[`E2E_${String(name).toUpperCase()}_PATH`];
  if (!executablePath) return {};
  return name === 'chromium' ? { executablePath, args: ['--no-sandbox'] } : { executablePath };
}

export async function launchBrowser(browserType) {
  return browserType.launch(launchOptions(browserType.name()));
}

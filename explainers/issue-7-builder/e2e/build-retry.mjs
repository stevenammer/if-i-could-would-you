import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { newProject, startServer, waitStatus } from '../test/helpers.mjs';
import { launchBrowser } from './browser.mjs';

const server = await startServer();
const browser = await launchBrowser(chromium);
try {
  const { client, id } = await newProject(server);
  const context = await browser.newContext();
  await context.addCookies([{ name: 'i7v', value: client.cookie.slice(4), url: server.builderOrigin }]);
  const page = await context.newPage();
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const config = await response.json();
    await route.fulfill({ response, json: { ...config, turnstileTestMode: false } });
  });
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: `let activeWidget; let calls = 0;
      window.turnstile = {
        render(container, options) {
          if (activeWidget) throw Error('Previous widget was not removed');
          activeWidget = String(++calls);
          setTimeout(() => calls === 2 ? options['timeout-callback']() : options.callback('t'), 0);
          return activeWidget;
        },
        remove(widget) {
          if (widget !== activeWidget) throw Error('Wrong widget');
          activeWidget = null;
        },
      };`,
  }));
  const url = `${server.builderOrigin}/#project=${id}`;
  await page.goto(url);
  await page.locator('#spend-budget').fill('0.30');
  server.setScript(Array.from({ length: 3 }, () => ({ kind: 'status', status: 429 })));
  const started = page.waitForResponse((response) => response.url().endsWith('/build') && response.request().method() === 'POST');
  await page.locator('#thread-advance').click();
  assert.equal((await started).status(), 202);
  assert.equal((await waitStatus(client, id)).data.status, 'failed');
  await page.locator('#send-retry').click();
  await page.locator('#living-slot #spend-send').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-turns] li[data-status="failed"]').count(), 1);
  await page.locator('#living-slot #spend-send').click();
  await page.getByText("Cloudflare's check didn't finish. Try again.").waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#spend-send').isEnabled(), true);

  await page.reload();
  await page.locator('#living-slot #spend-send').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#living-post').getAttribute('data-stage'), 'build');
  assert.equal(await page.locator('#stage-list button[aria-label^="Spend it! Locked"]').count(), 1);
  assert.equal((await client.get(`/api/projects/${id}/send`)).data.turns.length, 1);

  server.setScript([]);
  await page.locator('#spend-budget').fill('0.30');
  await page.locator('#living-slot #spend-send').click();
  await page.locator('#try-good').waitFor({ timeout: 15000 });
  const { data } = await client.get(`/api/projects/${id}/send`);
  assert.deepEqual(data.turns.map((turn) => turn.status), ['failed', 'done']);
  assert.equal(data.turns[1].version, 1);
  assert.equal(data.turns[1].budgetMicros, 300000);
  assert.equal(await page.locator('#spend-send').isVisible(), false);
  console.log('A failed first build can be retried from Build before and after reload.');
} finally {
  await browser.close();
  await server.close();
}

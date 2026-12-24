// Run after npm run build with Playwright installed. No live chat service is used.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const dir = await mkdtemp(join(tmpdir(), 'promptguard-'));
let context;
try {
  // Limit the temporary extension to the synthetic test site.
  await cp('dist', dir, { recursive: true });
  const path = join(dir, 'manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  const local = ['http://127.0.0.1/*'];
  manifest.host_permissions = local;
  manifest.optional_host_permissions = [];
  for (const item of [...manifest.content_scripts, ...manifest.web_accessible_resources]) {
    item.matches = local;
  }
  await writeFile(path, JSON.stringify(manifest));
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
  });
  context.setDefaultTimeout(10000);
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await worker.evaluate(() => chrome.storage.sync.set({
    pg_settings: { genericAdapterSites: ['127.0.0.1'] },
  }));
  const page = await context.newPage();
  await page.route('http://127.0.0.1/**', route => route.fulfill({
    contentType: 'text/html',
    body: '<textarea placeholder="Message"></textarea><button onclick="this.textContent=\'Sent\'">Send</button>',
  }));
  await page.goto('http://127.0.0.1/');
  const composer = page.locator('textarea');
  const send = page.locator('button');
  const warning = page.locator('#promptguard-warning-host');
  // Wait for the extension content module to finish initializing.
  await page.waitForLoadState('networkidle');
  const sensitive = 'Please email fixture@example.org';
  await composer.fill(sensitive);
  await composer.press('Enter');
  await warning.waitFor({ state: 'attached' });
  await page.keyboard.press('Escape');
  await warning.waitFor({ state: 'detached' });
  assert.equal(await composer.inputValue(), sensitive);
  await send.click();
  await warning.waitFor({ state: 'attached' });
  assert.equal(await send.innerText(), 'Send');
  await page.keyboard.press('Escape');
  await warning.waitFor({ state: 'detached' });
  await composer.fill('Please summarize this paragraph');
  await send.click();
  assert.equal(await send.innerText(), 'Sent');
  assert.equal(await warning.count(), 0);
  console.log('Passed keyboard interception, cancellation, click interception and clean send.');
} finally {
  await context?.close();
  await rm(dir, { recursive: true, force: true });
}

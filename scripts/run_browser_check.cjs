/* Optional local UI verification. Install Playwright separately; no production dependency. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const names = process.argv.slice(2);
  if (!names.length || names.some(name => !/^browser-[a-z0-9-]+$/.test(name))) {
    throw new Error('Usage: node scripts/run_browser_check.cjs browser-travel-sources [browser-travel-preparation ...]');
  }
  const base = new URL(process.env.BROWSER_CHECK_URL || 'http://127.0.0.1:7894/');
  if (!['http:', 'https:'].includes(base.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)
      || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('BROWSER_CHECK_URL must be a loopback application origin without a query, credentials or path.');
  }
  const root = path.resolve(__dirname, '..');
  const outputDir = path.resolve(root, process.env.BROWSER_CHECK_OUTPUT || 'outputs/browser-checks');
  fs.mkdirSync(outputDir, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  try {
    for (const name of names) {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto(base.href);
        const source = fs.readFileSync(path.join(root, 'tests', name + '.js'), 'utf8');
        const fixture = (0, eval)('(' + source + ')');
        const report = await fixture(page, { outputDir });
        fs.writeFileSync(path.join(outputDir, name + '-result.json'), JSON.stringify(report, null, 2) + '\n');
        console.log(name + ': passed');
      } catch (error) {
        await page.screenshot({ path: path.join(outputDir, name + '-failure.png'), fullPage: true }).catch(() => {});
        throw error;
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || String(error)); process.exitCode = 1; });

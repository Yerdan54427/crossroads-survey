const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH });
    const page = await browser.newPage({ offline: true });
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err));
    const url = pathToFileURL(path.join(__dirname, '..', '十字路口交通调查.html'));
    url.hash = '/control';
    await page.goto(url.href);
    const select = page.locator('select[aria-label="历史指令"]');
    for (let i = 0; i <= 12; i++) {
      await select.selectOption(String(i));
      assert.equal(await select.locator('option').count(), 13);
      const demo = page.locator(`main.demo03[data-case="${i}"]`);
      await demo.locator('.status').waitFor();
      assert.ok(await demo.locator('canvas').evaluate(c => !!c.getContext('webgl2')));
      assert.equal(await demo.locator('.choices button').count(), i === 0 ? 3 : 2);
      const time = await demo.getAttribute('data-time');
      for (const [label, scenario] of [['优化前', 'baseline'], ['优化后', 'optimized']]) {
        await demo.getByRole('button', { name: label, exact: true }).click();
        await page.waitForFunction(([n, s]) => {
          const el = document.querySelector('main.demo03');
          return el?.dataset.case === String(n) && el.dataset.scenario === s;
        }, [i, scenario]);
        assert.equal(await demo.getAttribute('data-time'), time);
        assert.equal((await demo.getAttribute('data-state'))?.length, 19);
        assert.equal(await demo.getAttribute('data-case'), String(i));
        assert.equal(await demo.getAttribute('data-scenario'), scenario);
        assert.equal(await page.locator('.details tr.chosen').count(), 1);
      }
    }
    assert.equal(pageErrors.length, 0, pageErrors.map(String).join('\n'));
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    await browser?.close();
  }
})();

import { chromium } from 'playwright-core';
import { browserPath } from './browser-config.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const url = process.env.STUDIO_URL || 'http://127.0.0.1:5300/';
const chrome = browserPath;
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const results = {};
try {
  for (const withImage of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'zh-CN' });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'networkidle' });
    let imageBytes = 0;
    let imageHash = '';
    if (withImage) {
      const fixture = await page.evaluate(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 1200; canvas.height = 1200;
        const context = canvas.getContext('2d');
        const image = context.createImageData(1200, 1200);
        let seed = 0x12345678;
        for (let i = 0; i < image.data.length; i += 4) {
          seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
          image.data[i] = seed & 255; image.data[i + 1] = (seed >>> 8) & 255;
          image.data[i + 2] = (seed >>> 16) & 255; image.data[i + 3] = 255;
        }
        context.putImageData(image, 0, 0);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        const transfer = new DataTransfer();
        transfer.items.add(new File([blob], 'benchmark.png', { type: 'image/png' }));
        const input = document.querySelector('.ds-msg input[type=file][accept*=image]');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
        return { size: blob.size, hash: Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('') };
      });
      imageBytes = fixture.size;
      imageHash = fixture.hash;
      await page.locator('.ds-msg .ds-image img').waitFor();
      await page.waitForTimeout(1500);
    }
    const metrics = await page.evaluate(async () => {
      const longTasks = [];
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTasks.push(Math.round(entry.duration));
      });
      observer.observe({ type: 'longtask', buffered: false });
      const field = document.querySelector('.ds-msg.role-user textarea');
      field.focus();
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      const start = performance.now();
      for (let i = 0; i < 30; i += 1) {
        setValue.call(field, 'x'.repeat(i + 1));
        field.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      const elapsedMs = Math.round(performance.now() - start);
      await new Promise((resolve) => setTimeout(resolve, 300));
      observer.disconnect();
      return { elapsedMs, longTaskCount: longTasks.length, longestTaskMs: Math.max(0, ...longTasks), longTaskTotalMs: longTasks.reduce((sum, n) => sum + n, 0), longTasks };
    });
    const tokenLabel = await page.locator('.ds-messages__meta').innerText();
    if (withImage) {
      assert.match(tokenLabel, /文本约\s*\d+\s*tokens/);
      assert.match(tokenLabel, /图片（用量另计）/);
      await page.locator('.ds-worktabs button').filter({ hasText: '请求体' }).tap();
      const previewMatches = await page.locator('.ds-codearea').evaluate((editor) => {
        const body = JSON.parse(editor.value);
        const image = body.messages[0].content.find((part) => part.type === 'image_url');
        return image.image_url.url === document.querySelector('.ds-msg .ds-image img').getAttribute('src');
      });
      assert.equal(previewMatches, true, 'RAW preview retains the exact attachment');
      await page.locator('.ds-worktabs button').filter({ hasText: '上下文' }).tap();
      await page.getByRole('button', { name: '设置', exact: true }).tap();
      await page.getByRole('dialog', { name: '连接设置' }).getByPlaceholder('https://api.deepseek.com').fill('http://127.0.0.1:5399');
      await page.getByRole('button', { name: '关闭连接设置' }).tap();
      let sentImageHash = '';
      await page.route('**/api/proxy', async (route) => {
        const proxy = JSON.parse(route.request().postData());
        const body = JSON.parse(proxy.body);
        const imageUrl = body.messages[0].content.find((part) => part.type === 'image_url').image_url.url;
        assert.equal(body.messages[0].content[0].text, 'x'.repeat(30));
        sentImageHash = createHash('sha256').update(Buffer.from(imageUrl.split(',')[1], 'base64')).digest('hex');
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n' });
      });
      await page.locator('.ds-mobile-actions .ds-send').tap();
      await page.locator('.ds-response .ds-status').getByText('HTTP 200').waitFor({ timeout: 10000 });
      assert.equal(sentImageHash, imageHash, 'request transmits the original image bytes');
    }
    results[withImage ? 'withImage' : 'noImage'] = { imageBytes, ...metrics, tokenLabel, ...(withImage ? { previewAndRequestMatch: true } : {}) };
    await context.close();
  }
  console.log(JSON.stringify(results, null, 2));
  if (process.env.PERF_OUTPUT) {
    const output = path.resolve(process.env.PERF_OUTPUT);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify(results, null, 2) + '\n');
  }
} finally { await browser.close(); }

import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { browserPath } from './browser-config.mjs';

const url = process.env.STUDIO_URL || 'http://127.0.0.1:5300/';
const chrome = browserPath;
const output = process.env.SCREENSHOT_DIR || 'deliverables/mobile-phase2/screenshots';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const errors = [];
async function open(viewport = { width: 390, height: 844 }, options = {}) {
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, ...options });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  return { context, page };
}
async function visible(locator, label) {
  await locator.waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(await locator.isVisible(), true, label);
}
async function bounded(locator, viewport, label) {
  const b = await locator.boundingBox(); assert.ok(b && b.width > 0 && b.height > 0, label + ' has size');
  assert.ok(b.x >= -1 && b.y >= -1 && b.x + b.width <= viewport.width + 1 && b.y + b.height <= viewport.height + 1, label + ' is inside viewport');
}
try {
  // Cross every responsive boundary without remounting the workspace.
  {
    const { context, page } = await open();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.locator('.ds-msg__menu summary').first().tap();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(output, 'message-menu.png') });
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.ds-msg__menu').first().getAttribute('open'), null, 'Escape closes the menu');
    await page.locator('.ds-worktabs button').filter({ hasText: '参数' }).tap();
    await page.getByRole('button', { name: /查看 temperature 说明/ }).tap();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(output, 'parameter-help.png') });
    await page.locator('.ds-worktabs button').filter({ hasText: '上下文' }).tap();
    await page.locator('.ds-msg.role-user textarea').first().fill('旋转后保留的草稿');
    for (const [width, height] of [[320,260],[699,800],[700,800],[701,800],[999,500],[1000,500],[844,240],[1199,820],[1200,820],[1440,320],[390,844]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(120);
      const actual = await page.evaluate(() => ({ single: getComputedStyle(document.documentElement).getPropertyValue('--single-layout').trim(), drawer: getComputedStyle(document.documentElement).getPropertyValue('--drawer-layout').trim(), width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth }));
      const single = width <= 700 || (width <= 999 && height <= 500);
      assert.equal(actual.single, single ? '1' : '0', 'single boundary ' + width + 'x' + height);
      assert.equal(actual.drawer, width < 1200 ? '1' : '0', 'drawer boundary ' + width + 'x' + height);
      assert.equal(actual.overflow, false, 'no horizontal overflow ' + width + 'x' + height);
      await bounded(page.locator('.ds-topbar'), { width, height }, 'topbar ' + width + 'x' + height);
      if (width < 1200) {
        const [drawerButton, modes, menu] = await Promise.all([
          page.locator('.ds-brand__collapse').boundingBox(),
          page.locator('.ds-modeswitch').boundingBox(),
          page.locator('.ds-workspace-menu').boundingBox(),
        ]);
        assert.ok(drawerButton && modes && menu && drawerButton.x + drawerButton.width <= modes.x + 1 && modes.x + modes.width <= menu.x + 1 && menu.x + menu.width <= width + 1,
          'navigation controls do not overlap ' + width + 'x' + height);
      }
      await visible(page.locator('.ds-main'), 'editor after resize');
      assert.equal(await page.locator('.ds-response').isVisible(), !single, 'response column ' + width + 'x' + height);
      assert.equal(await page.locator('.ds-msg.role-user textarea').first().inputValue(), '旋转后保留的草稿', 'draft survives resize');
    }
    const viewportMeta = await page.locator('meta[name="viewport"]').getAttribute('content');
    assert.doesNotMatch(viewportMeta, /user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\D|$)/i, 'user zoom is not disabled');
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.5 });
    assert.ok(await page.evaluate(() => window.visualViewport.scale > 1), 'pinch zoom remains available');
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await page.setViewportSize({ width: 844, height: 240 });
    await page.getByRole('button', { name: '设置', exact: true }).tap();
    const dialog = page.getByRole('dialog', { name: '连接设置' });
    await dialog.locator('.ds-advanced__url').last().scrollIntoViewIfNeeded();
    await bounded(dialog.locator('.ds-advanced__url').last(), { width: 844, height: 240 }, 'last setting in short landscape');
    await page.screenshot({ path: path.join(output, 'short-landscape-settings.png') });
    await dialog.getByRole('button', { name: '关闭连接设置' }).tap();
    await context.close();
    console.log('PASS responsive boundaries, rotation and short settings');
  }

  // Explicit persistence and data-loss feedback.
  {
    const { context, page } = await open();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.locator('.ds-worktabs button').filter({ hasText: '请求体' }).tap();
    const raw = '{"model":"saved-model","messages":[{"role":"user","content":"保留"}]}';
    await page.locator('.ds-codearea').fill(raw);
    await page.waitForFunction((text) => JSON.parse(localStorage.getItem('dss.workspace.v1') || '{}').rawBody === text, raw);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.ds-worktabs button').filter({ hasText: '请求体' }).tap();
    assert.equal(await page.locator('.ds-codearea').inputValue(), raw, 'RAW draft survives reload');
    assert.match(await page.locator('.ds-modechip').innerText(), /RAW/);
    let attemptedRequest = false;
    page.on('request', (request) => { if (request.url().includes('/api/proxy')) attemptedRequest = true; });
    await page.locator('.ds-codearea').fill('{"broken":');
    await page.locator('.ds-valid.is-error').waitFor({ timeout: 10000 });
    assert.equal(await page.locator('.ds-mobile-actions .ds-send').isDisabled(), true, 'invalid RAW cannot be sent');
    await page.keyboard.press('Control+Enter');
    assert.equal(attemptedRequest, false, 'shortcut also validates the latest RAW body');
    const huge = JSON.stringify({ content: 'x'.repeat(500001) });
    await page.locator('.ds-codearea').fill(huge);
    await visible(page.getByRole('alert').filter({ hasText: '超过自动保存上限' }), 'large RAW warning');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('dss.workspace.v1')).rawBodyOmitted), true);
    await page.screenshot({ path: path.join(output, 'raw-storage-warning.png') });
    let unloadPrompted = false;
    page.once('dialog', (dialog) => { unloadPrompted = dialog.type() === 'beforeunload'; return dialog.accept(); });
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(unloadPrompted, true, 'oversized unsaved RAW prompts before leaving');
    await visible(page.getByRole('alert').filter({ hasText: '上次 RAW 请求体' }), 'RAW restore warning');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('dss.workspace.v1') || '{}').unresolvedRawLoss === true);
    await page.reload({ waitUntil: 'networkidle' });
    await visible(page.getByRole('alert').filter({ hasText: '上次 RAW 请求体' }), 'RAW warning survives repeated reload');
    await page.getByRole('button', { name: '知道了' }).tap();
    await context.close();
    console.log('PASS RAW recovery and size-limit feedback');
  }
  {
    const { context, page } = await open();
    await context.addInitScript(() => {
      window.__blockStorage = true;
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (window.__blockStorage && key.startsWith('dss.')) throw new DOMException('quota', 'QuotaExceededError');
        return original.call(this, key, value);
      };
    });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.locator('.ds-msg.role-user textarea').first().fill('未保存草稿');
    await visible(page.getByRole('alert').filter({ hasText: '存储不可用或容量不足' }), 'storage failure warning');
    await page.evaluate(() => { window.__blockStorage = false; });
    await page.locator('.ds-msg.role-user textarea').first().fill('恢复保存的草稿');
    await page.getByRole('alert').filter({ hasText: '存储不可用或容量不足' }).waitFor({ state: 'hidden' });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('dss.workspace.v1') || '{}').messages?.[0]?.content === '恢复保存的草稿');
    await context.close();
    console.log('PASS storage failure and recovery');
  }
  {
    const { context, page } = await open();
    await page.goto(url, { waitUntil: 'networkidle' });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await page.locator('.ds-msg input[type=file][accept*=image]').first().setInputFiles({ name: 'tiny.png', mimeType: 'image/png', buffer: png });
    await page.locator('.ds-msg .ds-image img').waitFor();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('dss.workspace.v1') || '{}').messages?.[0]?.images?.length === 1);
    await page.reload({ waitUntil: 'networkidle' });
    await visible(page.getByRole('alert').filter({ hasText: '图片未随工作区保存' }), 'missing image warning');
    assert.equal(await page.locator('.ds-mobile-actions .ds-send').isDisabled(), true, 'cannot silently send missing image');
    await page.screenshot({ path: path.join(output, 'image-recovery-warning.png') });
    await page.locator('.ds-image__remove').first().tap();
    assert.equal(await page.locator('.ds-mobile-actions .ds-send').isDisabled(), false, 'can send after removing missing image');
    await context.close();
    console.log('PASS missing image recovery');
  }
  {
    const { context, page } = await open();
    await page.goto(url, { waitUntil: 'networkidle' });
    const field = page.locator('.ds-msg.role-user textarea').first();
    await field.fill('已保存内容');
    await page.locator('.ds-workspace-menu summary').tap();
    await page.getByRole('button', { name: '保存预设' }).tap();
    await field.fill('尚未保存的内容');
    await page.getByRole('button', { name: '预设与历史' }).tap();
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.locator('.ds-preset').first().tap();
    assert.equal(await field.inputValue(), '尚未保存的内容', 'cancel preserves unsaved workspace');
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('.ds-preset').first().tap();
    assert.equal(await field.inputValue(), '已保存内容', 'confirmed preset applies');
    await page.getByRole('button', { name: '预设与历史' }).tap();
    await page.locator('.ds-preset .ds-sidebar__menu summary').first().tap();
    await page.getByRole('button', { name: '复制预设' }).tap();
    assert.equal(await page.locator('.ds-preset').count(), 2, 'preset duplicate');
    await page.locator('.ds-preset .ds-sidebar__menu summary').first().tap();
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('button', { name: '删除预设' }).tap();
    assert.equal(await page.locator('.ds-preset').count(), 2, 'cancel preset deletion');
    await page.locator('.ds-preset .ds-sidebar__menu summary').first().tap();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '删除预设' }).tap();
    assert.equal(await page.locator('.ds-preset').count(), 1, 'confirm preset deletion');
    await page.locator('.ds-mobile-backdrop').tap({ position: { x: 380, y: 400 } });
    await page.getByRole('button', { name: 'Chat', exact: true }).tap();
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('button', { name: '清空对话' }).tap();
    await page.getByRole('button', { name: 'Studio', exact: true }).tap();
    assert.equal(await field.inputValue(), '已保存内容', 'cancel preserves shared chat context');
    await context.close();
    console.log('PASS destructive-action guards');
  }

  {
    const { context, page } = await open();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.locator('.ds-msg__menu summary').first().tap();
    await page.getByRole('button', { name: '以完整 JSON 编辑' }).tap();
    const editor = page.locator('.ds-msg textarea').first();
    await editor.fill('{"role":"user","content":"保留我","custom_field":"额外数据"}');
    await page.locator('.ds-msg__menu summary').first().tap();
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('button', { name: '切回普通编辑' }).tap();
    assert.match(await editor.inputValue(), /custom_field/, 'cancel preserves unsupported message JSON');
    await page.locator('.ds-msg__menu summary').first().tap();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '切回普通编辑' }).tap();
    assert.equal(await page.locator('.ds-msg textarea').first().inputValue(), '保留我', 'confirmed conversion remains available');
    await context.close();
    console.log('PASS message JSON loss warning');
  }
  {
    const { context, page } = await open();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => localStorage.getItem('dss.workspace.v1'));
    const preset = await page.evaluate(() => {
      const workspace = JSON.parse(localStorage.getItem('dss.workspace.v1'));
      const base = { id: 'preset', name: '原有预设', createdAt: 1, updatedAt: 1, endpoint: workspace.endpoint, params: {}, extraBody: '', messages: workspace.messages };
      localStorage.setItem('dss.presets.v1', JSON.stringify(Array.from({ length: 100 }, (_, index) => ({ ...base, id: `old-${index}` }))));
      return base;
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '预设与历史' }).tap();
    const imported = { version: 1, presets: [{ ...preset, name: '导入一' }, { ...preset, name: '导入二' }] };
    await page.locator('.ds-sidebar__footer input[type=file]').setInputFiles({ name: 'presets.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(imported)) });
    await page.waitForFunction(() => document.querySelectorAll('.ds-preset').length === 102);
    assert.equal(await page.locator('.ds-preset').count(), 102, 'import does not evict existing presets');
    await context.close();
    console.log('PASS preset import preserves existing data');
  }

  // Chat must use the shared message list even after hand-editing RAW JSON.
  {
    const { context, page } = await open();
    await page.goto(url, { waitUntil: 'networkidle' });
    let sentBody;
    await page.route('**/api/proxy', async (route) => {
      sentBody = JSON.parse(JSON.parse(route.request().postData()).body);
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n' });
    });
    await page.locator('.ds-worktabs button').filter({ hasText: '请求体' }).tap();
    await page.locator('.ds-codearea').fill('{"model":"raw-only","messages":[{"role":"user","content":"old raw"}]}');
    await page.getByRole('button', { name: 'Chat', exact: true }).tap();
    await page.getByRole('button', { name: '连接设置', exact: true }).tap();
    await visible(page.getByRole('dialog', { name: '连接设置' }), 'Chat connection settings');
    await page.getByRole('button', { name: '关闭连接设置' }).tap();
    await page.locator('.ds-chat__box textarea').evaluate((field) => {
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (char) => char.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
      field.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    });
    await visible(page.locator('.ds-chat__thumb img'), 'pasted image is attached');
    await page.locator('.ds-chat__thumb button').tap();
    await page.locator('.ds-chat__box textarea').fill('聊天实际消息');
    await page.screenshot({ path: path.join(output, 'chat-portrait.png') });
    await page.locator('.ds-chat__send').tap();
    await page.waitForFunction(() => document.querySelector('.ds-chat')?.textContent.includes('ok'));
    assert.equal(sentBody.model, 'deepseek-flash');
    assert.equal(sentBody.messages.at(-1).content, '聊天实际消息');
    await page.getByRole('button', { name: 'Studio', exact: true }).tap();
    await page.locator('.ds-worktabs button').filter({ hasText: '上下文' }).tap();
    const userField = page.locator('.ds-msg.role-user textarea').first();
    await userField.fill('恢复前的未保存修改');
    await page.getByRole('button', { name: '预设与历史' }).tap();
    await page.locator('.ds-sidebar__tab').filter({ hasText: '历史' }).tap();
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.locator('.ds-history').first().tap();
    assert.equal(await userField.inputValue(), '恢复前的未保存修改', 'cancel history restore');
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('.ds-history').first().tap();
    assert.equal(await page.locator('.ds-msg.role-user textarea').first().inputValue(), '聊天实际消息', 'history restores request');
    await page.getByRole('button', { name: '查看响应' }).tap();
    assert.match(await page.locator('.ds-response').innerText(), /ok/, 'history restores response');
    await page.getByRole('button', { name: '生图', exact: true }).tap();
    await visible(page.getByRole('button', { name: '配置 API Key' }), 'image API key entry');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(output, 'image-mode.png') });
    await context.close();
    console.log('PASS RAW-to-Chat request consistency');
  }

  {
    const { context, page } = await open();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.route('**/api/proxy', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 6000));
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"choices":[{"delta":{"content":"异步结果"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n' });
    });
    const field = page.locator('.ds-msg.role-user textarea').first();
    await field.fill('发送前内容');
    await page.locator('.ds-workspace-menu summary').tap();
    await page.getByRole('button', { name: '保存预设' }).tap();
    await page.locator('.ds-mobile-actions .ds-send').tap();
    await page.getByRole('button', { name: '返回编辑' }).tap();
    await field.fill('发送后修改的内容');
    await page.getByRole('button', { name: '设置', exact: true }).tap();
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog', { name: '连接设置' }).isVisible(), false, 'Escape closes settings');
    assert.match(await page.locator('.ds-mobile-actions .ds-send').innerText(), /停止/, 'closing settings does not abort request');
    await page.locator('.ds-workspace-menu summary').tap();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.ds-workspace-menu').getAttribute('open'), null, 'Escape closes workspace menu');
    assert.match(await page.locator('.ds-mobile-actions .ds-send').innerText(), /停止/, 'closing menu does not abort request');
    await page.locator('.ds-workspace-menu summary').tap();
    await page.getByRole('button', { name: '新建工作区' }).tap();
    await visible(page.locator('.ds-toast').filter({ hasText: '请求运行中' }), 'reset blocked during request');
    assert.equal(await field.inputValue(), '发送后修改的内容');
    await page.getByRole('button', { name: '预设与历史' }).tap();
    await page.locator('.ds-preset').first().tap();
    assert.equal(await field.inputValue(), '发送后修改的内容', 'preset cannot replace a running workspace');
    await page.locator('.ds-mobile-backdrop').tap({ position: { x: 380, y: 400 } });
    await page.locator('.ds-mobile-actions__status').getByText(/已完成/).waitFor({ timeout: 10000 });
    assert.equal(await page.locator('.ds-msg').count(), 1, 'result is not appended to an edited conversation');
    await visible(page.locator('.ds-toast').filter({ hasText: '上下文在请求期间已改变' }), 'skipped auto-append feedback');
    await page.getByRole('button', { name: '查看响应' }).tap();
    await page.locator('.ds-response__head button').filter({ hasText: '追加' }).tap();
    assert.equal(await page.locator('.ds-msg').count(), 2, 'manual append remains available');
    await context.close();
    console.log('PASS concurrent editing and workspace guards');
  }

  {
    const { context, page } = await open();
    await page.goto(url, { waitUntil: 'networkidle' });
    const content = Array.from({ length: 120 }, (_, i) => `第 ${i} 段响应内容。`).join('\n\n');
    const event = JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] });
    await page.route('**/api/proxy', (route) => route.fulfill({ status: 200, contentType: 'text/event-stream', body: `data: ${event}\n\ndata: [DONE]\n\n` }));
    await page.locator('.ds-msg textarea').first().fill('检查滚动');
    await page.locator('.ds-mobile-actions .ds-send').tap();
    await page.locator('.ds-response .ds-status').getByText('HTTP 200').waitFor({ timeout: 10000 });
    await page.locator('.ds-response .ds-md p').last().waitFor({ timeout: 10000 });
    const body = page.locator('.ds-response__body');
    await body.evaluate((el) => { el.scrollTop = 400; });
    const saved = await body.evaluate((el) => el.scrollTop);
    assert.ok(saved > 100, 'long response can scroll');
    await page.getByRole('button', { name: '返回编辑' }).tap();
    await page.getByRole('button', { name: '查看响应' }).tap();
    assert.ok(Math.abs((await body.evaluate((el) => el.scrollTop)) - saved) < 5, 'response scroll survives edit switch');
    await page.locator('.ds-response__tabs button').filter({ hasText: '原始响应' }).tap();
    await page.locator('.ds-response__tabs button').filter({ hasText: '内容' }).tap();
    assert.ok(Math.abs((await body.evaluate((el) => el.scrollTop)) - saved) < 5, 'response scroll survives tab switch');
    await context.close();
    console.log('PASS response scroll restoration');
  }

  // Desktop shortcuts, a cancelled request, preset export and clipboard failure.
  {
    const { context, page } = await open({ width: 1440, height: 900 }, { isMobile: false, hasTouch: false, acceptDownloads: true });
    await page.goto(url, { waitUntil: 'networkidle' });
    let requests = 0;
    await page.route('**/api/proxy', async (route) => {
      requests += 1;
      if (requests === 1) await new Promise((resolve) => setTimeout(resolve, 2500));
      try { await route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"choices":[{"delta":{"content":"重发成功"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n' }); } catch { /* First request may have been aborted. */ }
    });
    await page.getByPlaceholder('输入消息内容').fill('快捷键测试');
    await page.locator('.ds-chip').filter({ hasText: '连接设置' }).click();
    await page.getByRole('dialog', { name: '连接设置' }).locator('input[type=password]').fill('example-test-secret');
    await page.getByRole('button', { name: '关闭连接设置' }).click();
    await page.keyboard.press('Control+S');
    assert.equal(await page.locator('.ds-preset').count(), 1, 'desktop save shortcut');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出全部' }).click(),
    ]);
    const exported = JSON.parse(await readFile(await download.path(), 'utf8'));
    assert.equal(exported.presets.length, 1, 'preset export is a valid download');
    assert.equal(exported.presets[0].endpoint.apiKey, '', 'preset export excludes the key');
    assert.equal(JSON.stringify(exported).includes('example-test-secret'), false, 'preset export does not leak the key');
    const firstRequest = page.waitForRequest('**/api/proxy');
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Control+Enter');
    await firstRequest;
    await page.locator('.ds-response .ds-status').getByText('运行中').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.ds-response .ds-status').getByText('已取消').waitFor({ timeout: 10000 });
    assert.equal(requests, 1, 'repeated shortcut does not start concurrent requests');
    await page.locator('.ds-response__head button').filter({ hasText: '重发' }).click();
    await page.locator('.ds-response .ds-status').getByText('HTTP 200').waitFor({ timeout: 10000 });
    assert.equal(requests, 2, 'retry starts a fresh request');
    await page.locator('.ds-response__tabs button').filter({ hasText: '原始响应' }).click();
    assert.match(await page.locator('.ds-response__body pre').innerText(), /data:/, 'raw response view');
    await page.locator('.ds-response__tabs button').filter({ hasText: '流式帧' }).click();
    assert.ok(await page.locator('.ds-frame').count() > 0, 'stream frames view');
    await page.locator('.ds-response__tabs button').filter({ hasText: '头信息' }).click();
    assert.match(await page.locator('.ds-headers-view').innerText(), /content-type/i, 'request and response headers view');
    await page.locator('.ds-response__tabs button').filter({ hasText: '内容' }).click();
    await page.locator('.ds-msg').first().dragTo(page.locator('.ds-msg').last());
    assert.equal(await page.locator('.ds-msg .ds-role-select select').first().inputValue(), 'assistant', 'desktop drag reorders messages');
    await page.locator('.ds-worktabs button').filter({ hasText: '请求体' }).click();
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
    await page.getByRole('button', { name: '复制请求体' }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(copied.replace(/\r\n/g, '\n'), (await page.locator('.ds-codearea').inputValue()).replace(/\r\n/g, '\n'), 'request body copies to clipboard');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } }));
    await page.getByRole('button', { name: '复制请求体' }).click();
    await visible(page.locator('.ds-toast').filter({ hasText: '复制失败' }), 'clipboard failure feedback');
    await context.close();
    console.log('PASS desktop shortcuts, abort, retry, export and clipboard feedback');
  }

  // An incomplete stream is shown as an error with partial output still visible.
  {
    const { context, page } = await open();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.route('**/api/proxy', (route) => route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"choices":[{"delta":{"content":"部分输出"}}]}\n\n' }));
    await page.locator('.ds-msg.role-user textarea').first().fill('测试中断');
    await page.locator('.ds-mobile-actions .ds-send').tap();
    await visible(page.locator('.ds-errorbox'), 'interrupted stream error');
    assert.match(await page.locator('.ds-response').innerText(), /部分输出/);
    assert.match(await page.locator('.ds-response .ds-status').innerText(), /请求失败/);
    await page.screenshot({ path: path.join(output, 'interrupted-stream.png') });
    await page.setViewportSize({ width: 320, height: 260 });
    await page.waitForTimeout(250);
    const body = await page.locator('.ds-response__body').boundingBox();
    assert.ok(body && body.height >= 44, 'response body is reachable in a very short viewport');
    await page.locator('.ds-errorbox').scrollIntoViewIfNeeded();
    const panel = await page.locator('.ds-response').boundingBox();
    const errorBox = await page.locator('.ds-errorbox').boundingBox();
    assert.ok(panel && errorBox && errorBox.y < panel.y + panel.height && errorBox.y + errorBox.height > panel.y,
      'error can be scrolled into the response viewport');
    await page.screenshot({ path: path.join(output, 'short-response.png') });
    await context.close();
    console.log('PASS interrupted stream and short response');
  }
  assert.deepEqual(errors, [], 'no uncaught browser errors');
} finally { await browser.close(); }

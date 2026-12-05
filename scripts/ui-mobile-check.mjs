import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { browserPath } from './browser-config.mjs';

// Start Vite and scripts/mock-server.mjs first, as for the other smoke scripts.
const url = process.env.STUDIO_URL || 'http://127.0.0.1:5300/';
const mockUrl = process.env.MOCK_URL || 'http://127.0.0.1:5399';
const chrome = browserPath;
const screenshotDir = process.env.SCREENSHOT_DIR || 'deliverables/mobile-phase2/screenshots/matrix';
const sizes = [[320,640],[360,800],[390,844],[430,932],[768,1024],[844,390],[1024,768],[1180,820],[1440,900]];
const screenshots = new Map([['320x640','phone-small.png'],['390x844','phone-portrait.png'],['844x390','phone-landscape.png'],['768x1024','tablet-portrait.png'],['1024x768','tablet-landscape.png'],['1440x900','desktop.png']]);
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const pageErrors = [];
const tap = async (locator, touch = true) => touch ? locator.tap() : locator.click();
const visible = async (locator, message) => assert.equal(await locator.isVisible(), true, message);
const flag = async (page, name) => page.evaluate((key) => getComputedStyle(document.documentElement).getPropertyValue(key).trim() === '1', name);
const within = (inner, outer, name) => {
  assert.ok(inner && outer, name + ' has bounds');
  assert.ok(inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1, name + ' is reachable');
};
await mkdir(screenshotDir, { recursive: true });
try {
  for (const [width, height] of sizes) {
    const touch = width < 1200;
    const single = width <= 700 || (width <= 999 && height <= 500);
    const drawer = width < 1200;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: width <= 700, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on('pageerror', (e) => pageErrors.push(width + 'x' + height + ': ' + e.message));
    await page.goto(url, { waitUntil: 'networkidle' });
    assert.equal(await flag(page, '--single-layout'), single, 'single layout ' + width + 'x' + height);
    assert.equal(await flag(page, '--drawer-layout'), drawer, 'drawer layout ' + width + 'x' + height);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no page horizontal overflow');
    await visible(page.locator('.ds-main'), 'editor visible');
    assert.equal(await page.locator('.ds-response').isVisible(), !single, 'response visibility');
    const viewport = { x: 0, y: 0, width, height };
    within(await page.locator('.ds-topbar').boundingBox(), viewport, 'top bar');
    within(await page.locator('.ds-worktabs').boundingBox(), viewport, 'work tabs');
    within(await page.locator('.ds-work').boundingBox(), viewport, 'editor');
    if (single) {
      const footer = page.locator('.ds-mobile-actions');
      await visible(footer, 'mobile actions');
      within(await footer.boundingBox(), viewport, 'mobile actions');
      const [work, actions] = await Promise.all([page.locator('.ds-work').boundingBox(), footer.boundingBox()]);
      assert.ok(work.y + work.height <= actions.y + 1, 'editor and actions do not overlap');
      for (const button of await footer.locator('button').all()) {
        const box = await button.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44, 'mobile action is at least 44px');
      }
    } else {
      const [main, response] = await Promise.all([page.locator('.ds-main').boundingBox(), page.locator('.ds-response').boundingBox()]);
      assert.ok(main.width >= 300 && response.width >= 300, 'two usable columns');
      assert.ok(main.x + main.width <= response.x + 1, 'columns do not overlap');
      within(response, viewport, 'response');
    }
    if (drawer) {
      const settings = page.getByRole('button', { name: '设置', exact: true });
      await tap(settings);
      const dialog = page.getByRole('dialog', { name: '连接设置' });
      await visible(dialog, 'connection dialog');
      for (const selector of ['.ds-provider select','input[placeholder="https://api.deepseek.com"]','input[placeholder="/chat/completions"]','input[placeholder="deepseek-chat"]','input[type="password"]','.ds-files',' .ds-headers']) {
        const field = dialog.locator(selector).first();
        await field.scrollIntoViewIfNeeded();
        await visible(field, 'setting ' + selector);
        within(await field.boundingBox(), viewport, 'setting ' + selector);
      }
      const minFont = await dialog.locator('input:not([type=file]), select').evaluateAll((nodes) => Math.min(...nodes.map((node) => parseFloat(getComputedStyle(node).fontSize))));
      assert.ok(minFont >= 16, 'mobile inputs at least 16px');
      await dialog.locator('.ds-advanced__url').last().scrollIntoViewIfNeeded();
      within(await dialog.locator('.ds-advanced__url').last().boundingBox(), viewport, 'last setting');
      await tap(dialog.getByRole('button', { name: '关闭连接设置' }));
      assert.equal(await dialog.isVisible(), false, 'settings close');
    }
    const shot = screenshots.get(width + 'x' + height);
    if (shot) {
      if (drawer) {
        await tap(page.getByRole('button', { name: '设置', exact: true }));
        const settings = page.getByRole('dialog', { name: '连接设置' });
        await settings.getByPlaceholder('https://api.deepseek.com').fill(mockUrl);
        await settings.getByPlaceholder('deepseek-chat').fill('mock-model');
        await tap(settings.getByRole('button', { name: '关闭连接设置' }));
      } else {
        await page.getByPlaceholder('https://api.deepseek.com').fill(mockUrl);
        await page.getByPlaceholder('deepseek-chat').fill('mock-model');
      }
      await page.locator('.ds-msg.role-user textarea').first().fill('请解释这个 API 请求的主要参数。');
      await tap(page.locator(single ? '.ds-mobile-actions .ds-send' : '.ds-topbar .ds-send'), touch);
      await page.locator('.ds-response .ds-status').getByText('HTTP 200').waitFor({ timeout: 10000 });
      if (single) {
        const body = await page.locator('.ds-response__body').boundingBox();
        assert.ok(body && body.height >= 44, 'response content remains reachable');
        assert.equal(await page.locator('.ds-viewbar').evaluate((el) => getComputedStyle(el).position), 'static', 'response controls do not cover output');
        for (const button of await page.locator('.ds-response__head button:visible').all()) {
          within(await button.boundingBox(), viewport, 'response action');
          assert.ok(await button.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'response action text fits');
        }
        const title = await page.locator('.ds-response__title').boundingBox();
        assert.ok(title && title.height < 25, 'response title does not wrap');
        await page.screenshot({ path: path.join(screenshotDir, 'response-' + width + 'x' + height + '.png') });
        await tap(page.getByRole('button', { name: '返回编辑' }));
      }
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(screenshotDir, shot) });
    }
    if (width === 1440) {
      await tap(page.getByRole('button', { name: '预设与历史' }), false);
      await page.waitForTimeout(250);
      const main = await page.locator('.ds-main').boundingBox();
      const response = await page.locator('.ds-response').boundingBox();
      assert.ok(main.width >= 420 && response.width >= 380 && main.x + main.width <= response.x + 1, 'collapsed desktop grid remains usable');
    }
    console.log('PASS viewport ' + width + 'x' + height);
    await context.close();
  }

  // Exercise the whole touch flow against the local mock API.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push('flow: ' + e.message));
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '生图', exact: true }).tap();
  await page.getByRole('button', { name: '配置 API Key' }).tap();
  let imageDialog = page.getByRole('dialog', { name: '连接设置' });
  await imageDialog.locator('input[type=password]').pressSequentially('image-key');
  assert.equal(await imageDialog.locator('input[type=password]').inputValue(), 'image-key', 'image key can be typed directly');
  await imageDialog.getByRole('button', { name: '关闭连接设置' }).tap();
  await page.getByRole('button', { name: 'Studio', exact: true }).tap();
  await tap(page.getByRole('button', { name: '设置', exact: true }));
  let dialog = page.getByRole('dialog', { name: '连接设置' });
  await dialog.getByPlaceholder('https://api.deepseek.com').fill(mockUrl);
  await dialog.getByPlaceholder('deepseek-chat').fill('mock-model');
  await dialog.locator('input[type=password]').fill('mock-key');
  await dialog.getByRole('button', { name: '添加 header' }).tap();
  await dialog.getByPlaceholder('header-name').fill('x-test');
  await dialog.getByPlaceholder('value', { exact: true }).fill('mobile');
  await dialog.getByRole('button', { name: '关闭连接设置' }).tap();
  assert.match(await page.locator('.ds-connection-summary').innerText(), /mock-model/);
  assert.match(await page.locator('.ds-connection-summary').innerText(), /已配置/);

  const firstText = page.locator('.ds-msg textarea').first();
  await firstText.fill('移动端请求内容');
  await page.locator('.ds-worktabs button').filter({ hasText: '参数' }).tap();
  const pane = page.locator('.ds-work__pane').nth(1);
  await pane.evaluate((el) => { el.scrollTop = 300; });
  await page.getByRole('button', { name: /查看 temperature 说明/ }).tap();
  await visible(page.locator('.ds-field__description').first(), 'parameter hint');
  await pane.evaluate((el) => { el.scrollTop = 300; });
  const before = await pane.evaluate((el) => el.scrollTop);
  await page.locator('.ds-worktabs button').filter({ hasText: '请求体' }).tap();
  await page.locator('.ds-worktabs button').filter({ hasText: '参数' }).tap();
  assert.ok(Math.abs((await pane.evaluate((el) => el.scrollTop)) - before) < 50, 'parameter scroll position retained');
  await page.locator('.ds-worktabs button').filter({ hasText: '上下文' }).tap();
  assert.equal(await firstText.inputValue(), '移动端请求内容', 'message survives panel switches');

  await page.locator('.ds-msg-add > summary').tap();
  await page.locator('.ds-msg-add__roles button').filter({ hasText: 'assistant' }).tap();
  assert.equal(await page.locator('.ds-msg').count(), 2, 'one add entry chooses role');
  await page.locator('.ds-msg__menu').nth(1).locator('summary').tap();
  await page.locator('.ds-msg__menu').nth(1).getByRole('button', { name: '上移', exact: true }).tap();
  assert.equal(await page.locator('.ds-msg .ds-role-select select').first().inputValue(), 'assistant', 'touch move');
  await page.locator('.ds-msg__menu').first().locator('summary').tap();
  await page.locator('.ds-msg__menu').first().getByRole('button', { name: '下移', exact: true }).tap();
  assert.equal(await page.locator('.ds-msg .ds-role-select select').first().inputValue(), 'user', 'touch move down');
  await page.locator('.ds-msg__menu').nth(1).locator('summary').tap();
  await page.locator('.ds-msg__menu').nth(1).getByRole('button', { name: '上移', exact: true }).tap();
  await page.locator('.ds-msg__menu').first().locator('summary').tap();
  await page.locator('.ds-msg__menu').first().getByRole('button', { name: '复制这条消息' }).tap();
  assert.equal(await page.locator('.ds-msg').count(), 3, 'touch duplicate');
  await page.locator('.ds-msg__menu').first().locator('summary').tap();
  await page.locator('.ds-msg__menu').first().getByRole('button', { name: '删除这条消息' }).tap();
  assert.equal(await page.locator('.ds-msg').count(), 2, 'touch delete');

  await page.locator('.ds-workspace-menu summary').tap();
  await page.getByRole('button', { name: '保存预设' }).tap();
  await page.getByRole('button', { name: '预设与历史' }).tap();
  await page.locator('.ds-preset .ds-sidebar__menu summary').first().tap();
  await page.getByRole('button', { name: '重命名', exact: true }).tap();
  const rename = page.locator('.ds-preset__rename');
  await rename.fill('手机预设'); await rename.press('Enter');
  assert.equal(await page.locator('.ds-preset__name').first().innerText(), '手机预设', 'rename without double click');
  await page.locator('.ds-mobile-backdrop').tap({ position: { x: 380, y: 400 } });

  await page.locator('.ds-mobile-actions .ds-send').tap();
  await visible(page.locator('.ds-response'), 'request opens response');
  await page.getByRole('button', { name: '返回编辑' }).tap();
  await visible(page.locator('.ds-main'), 'can return to editing during request');
  await page.locator('.ds-mobile-actions__status').getByText(/已完成/).waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: '查看响应' }).tap();
  await page.locator('.ds-status').getByText('HTTP 200').waitFor({ timeout: 10000 });
  assert.match(await page.locator('.ds-response').innerText(), /mock/i, 'mock response rendered');
  await page.getByRole('button', { name: '返回编辑' }).tap();
  assert.equal(await page.locator('.ds-msg.role-user textarea').first().inputValue(), '移动端请求内容', 'editing preserved after response');
  await page.getByRole('button', { name: '预设与历史' }).tap();
  await page.locator('.ds-sidebar__tab').filter({ hasText: '历史' }).tap();
  await page.locator('.ds-history .ds-sidebar__menu summary').first().tap();
  await visible(page.getByRole('button', { name: '删除记录' }), 'history menu is explicit');
  await page.locator('.ds-mobile-backdrop').tap({ position: { x: 380, y: 400 } });

  await page.getByRole('button', { name: 'Chat', exact: true }).tap();
  await page.locator('.ds-chat__box textarea').fill('保留的聊天草稿');
  await page.getByRole('button', { name: '生图', exact: true }).tap();
  await page.getByRole('button', { name: '修改 API Key' }).tap();
  dialog = page.getByRole('dialog', { name: '连接设置' });
  assert.equal(await dialog.locator('input[type=password]').inputValue(), 'mock-key', 'image uses shared key');
  await dialog.locator('input[type=password]').fill('mock-key-updated');
  await dialog.getByRole('button', { name: '关闭连接设置' }).tap();
  await page.getByRole('button', { name: 'Chat', exact: true }).tap();
  assert.equal(await page.locator('.ds-chat__box textarea').inputValue(), '保留的聊天草稿', 'chat draft survives mode switches');
  await page.getByRole('button', { name: 'Studio', exact: true }).tap();
  await page.getByRole('button', { name: '设置', exact: true }).tap();
  dialog = page.getByRole('dialog', { name: '连接设置' });
  assert.equal(await dialog.locator('input[type=password]').inputValue(), 'mock-key-updated', 'shared key stays in sync');
  await dialog.getByRole('button', { name: '关闭连接设置' }).tap();
  assert.equal(await page.locator('.ds-msg.role-user textarea').first().inputValue(), '移动端请求内容', 'shared workspace survives mode switches');

  // Simulate a reduced visual viewport; real OS keyboard behavior still needs device testing.
  await page.locator('.ds-msg.role-user textarea').first().focus();
  await page.setViewportSize({ width: 390, height: 500 });
  await page.locator('.ds-msg.role-user textarea').first().scrollIntoViewIfNeeded();
  within(await page.locator('.ds-msg.role-user textarea').first().boundingBox(), { x:0, y:0, width:390, height:500 }, 'focused editor in reduced viewport');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.ds-mobile-actions .ds-send').tap();
  await page.locator('.ds-mobile-actions .ds-send').getByText('停止').waitFor();
  await page.locator('.ds-mobile-actions .ds-send').tap();
  await page.locator('.ds-mobile-actions__status').getByText(/已停止/).waitFor({ timeout: 10000 });
  await context.close();

  const touchDesktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true });
  const touchPage = await touchDesktop.newPage();
  touchPage.on('pageerror', (e) => pageErrors.push('touch desktop: ' + e.message));
  await touchPage.goto(url, { waitUntil: 'networkidle' });
  assert.equal(await flag(touchPage, '--drawer-layout'), false, 'wide touch device keeps desktop grid');
  await visible(touchPage.locator('.ds-msg__menu summary').first(), 'touch actions visible on wide screens');
  await touchPage.locator('.ds-msg__menu summary').first().tap();
  await visible(touchPage.getByRole('button', { name: '复制这条消息' }), 'wide touch menu opens without hover');
  await touchDesktop.close();
  assert.deepEqual(pageErrors, [], 'no uncaught browser errors');
  console.log('PASS touch workflow, state, settings, history, response, wide touch and reduced viewport');
} finally { await browser.close(); }

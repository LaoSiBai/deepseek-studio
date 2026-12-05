import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { browserPath, mockUrl, studioUrl } from './browser-config.mjs';

const browser = await chromium.launch({ executablePath: browserPath, headless: true });
const errors = [];
const animation = (locator) => locator.evaluate((el) => getComputedStyle(el).animationName);
const matrixX = (locator) => locator.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);

async function openPage(viewport, reducedMotion = 'no-preference') {
  const touch = viewport.width < 1200;
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: viewport.width < 700, reducedMotion });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/env', (route) => route.fulfill({ status: 200, json: {} }));
  await page.goto(studioUrl, { waitUntil: 'networkidle' });
  return { context, page };
}

try {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const { context, page } = await openPage(viewport);
    const mobile = viewport.width < 1200;
    const trigger = page.locator(mobile ? '.ds-connection-summary__settings' : '.ds-main .ds-chip');
    await trigger.focus();
    await trigger.evaluate((button) => button.click());
    const dialog = page.getByRole('dialog', { name: '连接设置' });
    await dialog.waitFor();
    const progress = await page.waitForFunction(() => {
      const panel = document.querySelector('[role="dialog"][aria-label="连接设置"]');
      if (!panel) return false;
      const offset = new DOMMatrix(getComputedStyle(panel).transform).m41;
      const width = panel.getBoundingClientRect().width;
      return offset > 1 && offset < width - 1 ? { offset, width } : false;
    }, null, { polling: 'raf', timeout: 1500 });
    const { offset: openingX, width: panelWidth } = await progress.jsonValue();
    assert.ok(openingX > 0 && openingX < panelWidth, `settings slides in at ${viewport.width}px`);
    await dialog.getByRole('button', { name: '关闭连接设置' }).evaluate((button) => button.click());
    const overlay = page.locator('.ds-endpoint--dialog');
    await page.waitForFunction(() => document.querySelector('.ds-endpoint--dialog')?.getAttribute('aria-hidden') === 'true');
    assert.equal(await overlay.evaluate((el) => getComputedStyle(el).pointerEvents), 'none', 'closed backdrop immediately lets clicks through');
    await page.waitForFunction((selector) => document.activeElement === document.querySelector(selector), mobile ? '.ds-connection-summary__settings' : '.ds-main .ds-chip');
    await trigger.evaluate((button) => button.click());
    await dialog.waitFor();
    assert.equal(await overlay.getAttribute('aria-hidden'), null, 'reopening interrupts the closing transition');
    await page.keyboard.press('Escape');
    assert.equal(await dialog.isVisible(), false, 'Escape immediately closes settings semantically');
    await page.waitForTimeout(330);
    assert.equal(await overlay.locator('.ds-endpoint__controls').count(), 0, 'closed settings controls are removed after their exit');

    const text = page.locator('.ds-msg.role-user textarea').first();
    await text.fill('页签和模式切换保留的草稿');
    const editorPane = page.locator('.ds-work__pane').first();
    await page.locator('.ds-messages').evaluate((el) => { el.style.paddingBottom = '1200px'; });
    await editorPane.evaluate((el) => { el.scrollTop = 275; });
    const savedScroll = await editorPane.evaluate((el) => el.scrollTop);
    assert.ok(savedScroll > 0, 'scroll fixture is scrollable');
    const workIndicator = page.locator('.ds-worktabs__indicator');
    const workStart = await matrixX(workIndicator);
    await page.locator('.ds-worktabs button').filter({ hasText: '参数' }).evaluate((button) => button.click());
    assert.equal(await page.locator('.ds-work__pane').nth(1).isVisible(), true, 'tab selection is immediate');
    assert.equal(await animation(page.locator('.ds-work__pane').nth(1)), 'ds-motion-enter-forward', 'tab enters in selection direction');
    await page.waitForTimeout(240);
    assert.ok(await matrixX(workIndicator) > workStart, 'tab indicator moves to the selected tab');
    await page.locator('.ds-worktabs button').filter({ hasText: '上下文' }).evaluate((button) => button.click());
    assert.equal(await text.inputValue(), '页签和模式切换保留的草稿', 'tab switch keeps draft');
    assert.equal(await editorPane.evaluate((el) => el.scrollTop), savedScroll, 'tab switch keeps the editor scroll position');
    assert.equal(await animation(page.locator('.ds-work__pane').first()), 'ds-motion-enter-backward', 'backward tab has the opposite direction');

    const modeIndicator = page.locator('.ds-modeswitch__indicator');
    const modeStart = await matrixX(modeIndicator);
    await page.locator('.ds-modeswitch button').filter({ hasText: 'Chat' }).evaluate((button) => button.click());
    assert.equal(await page.locator('.ds-chat').isVisible(), true, 'mode selection is immediate');
    assert.equal(await animation(page.locator('.ds-chat')), 'ds-motion-enter-forward', 'mode enters in selection direction');
    await page.waitForTimeout(240);
    assert.ok(await matrixX(modeIndicator) > modeStart, 'mode indicator follows the selection');
    await page.waitForFunction(() => document.querySelector('.ds-chat-msg')?.dataset.motionComplete === 'true');
    await page.locator('.ds-chat__box textarea').fill('Chat 独立草稿');
    await page.locator('.ds-modeswitch button').filter({ hasText: '生图' }).evaluate((button) => button.click());
    await page.locator('.ds-modeswitch button').filter({ hasText: 'Chat' }).evaluate((button) => button.click());
    assert.equal(await page.locator('.ds-chat__box textarea').inputValue(), 'Chat 独立草稿', 'rapid mode switches keep Chat draft');
    assert.equal(await animation(page.locator('.ds-chat-msg').first()), 'none', 'returning to Chat does not reanimate existing messages');
    await page.locator('.ds-modeswitch button').filter({ hasText: 'Studio' }).evaluate((button) => button.click());
    assert.equal(await text.inputValue(), '页签和模式切换保留的草稿', 'mode switches keep shared workspace draft');

    if (mobile) {
      const drawer = page.locator('.ds-sidebar');
      const backdrop = page.locator('.ds-mobile-backdrop');
      await page.getByRole('button', { name: '预设与历史' }).evaluate((button) => button.click());
      assert.equal(await drawer.getAttribute('inert'), null, 'opened drawer is interactive');
      await page.waitForTimeout(40);
      await page.getByRole('button', { name: '预设与历史' }).evaluate((button) => button.click());
      assert.notEqual(await drawer.getAttribute('inert'), null, 'closing drawer is immediately inert');
      assert.equal(await backdrop.evaluate((el) => getComputedStyle(el).pointerEvents), 'none', 'closing drawer backdrop stops intercepting');
      await page.getByRole('button', { name: '预设与历史' }).evaluate((button) => button.click());
      assert.equal(await drawer.getAttribute('inert'), null, 'drawer can be reopened mid-transition');
      await page.getByRole('button', { name: '预设与历史' }).evaluate((button) => button.click());
      await page.getByRole('button', { name: '查看响应' }).tap();
      assert.equal(await page.locator('.ds-response').isVisible(), true, 'response switches immediately');
      await page.getByRole('button', { name: '返回编辑' }).tap();
      assert.equal(await text.inputValue(), '页签和模式切换保留的草稿', 'response switch keeps the editor');
    }
    await context.close();
    console.log(`PASS motion, interrupted panels, focus and preserved drafts ${viewport.width}x${viewport.height}`);
  }

  {
    const { context, page } = await openPage({ width: 390, height: 844 }, 'reduce');
    await page.locator('.ds-worktabs button').filter({ hasText: '参数' }).evaluate((button) => button.click());
    assert.equal(await animation(page.locator('.ds-work__pane').nth(1)), 'ds-motion-fade', 'reduced motion uses a short fade for new panels');
    assert.equal(await page.locator('.ds-worktabs__indicator').evaluate((el) => getComputedStyle(el).transitionDuration), '0s', 'reduced motion moves selection without animation');
    await page.getByRole('button', { name: '设置', exact: true }).evaluate((button) => button.click());
    const dialog = page.getByRole('dialog', { name: '连接设置' });
    await dialog.waitFor();
    assert.equal(await dialog.evaluate((el) => getComputedStyle(el).transform), 'none', 'reduced-motion settings do not slide');
    const duration = await page.locator('.ds-endpoint--dialog').evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration));
    assert.ok(duration >= .1 && duration <= .15, 'reduced-motion settings retain a short fade');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '预设与历史' }).evaluate((button) => button.click());
    assert.equal(await page.locator('.ds-sidebar').evaluate((el) => getComputedStyle(el).transform), 'none', 'reduced-motion drawer does not slide');
    await context.close();
    console.log('PASS reduced-motion fades and immediate controls');
  }
  {
    const { context, page } = await openPage({ width: 1440, height: 900 });
    await page.getByPlaceholder('https://api.deepseek.com').fill(mockUrl);
    await page.getByPlaceholder('deepseek-chat').fill('mock-model');
    await page.locator('.ds-modeswitch button').filter({ hasText: 'Chat' }).click();
    await page.evaluate(() => {
      window.__assistantEntrances = 0;
      document.addEventListener('animationstart', (event) => {
        if (event.target instanceof Element && event.target.matches('.ds-chat-msg.is-assistant')) window.__assistantEntrances += 1;
      });
    });
    await page.locator('.ds-chat__box textarea').fill('验证流式消息动效');
    await page.locator('.ds-chat__send').click();
    await page.locator('.ds-chat__send.is-stop').waitFor();
    await page.locator('.ds-chat__send.is-stop').waitFor({ state: 'hidden', timeout: 10000 });
    await page.waitForTimeout(250);
    assert.match(await page.locator('.ds-chat-msg.is-assistant').last().innerText(), /mock 流式响应/, 'mock stream completed in Chat');
    const entrances = await page.evaluate(() => window.__assistantEntrances);
    assert.ok(entrances >= 1 && entrances <= 2, `stream chunks do not replay entrance animation (${entrances})`);
    await context.close();
    console.log('PASS streamed Chat updates do not restart entrance animation');
  }
  assert.deepEqual(errors, [], 'no uncaught browser errors');
} finally {
  await browser.close();
}

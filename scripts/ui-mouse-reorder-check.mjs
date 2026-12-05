import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { browserPath, studioUrl } from './browser-config.mjs';

const browser = await chromium.launch({ executablePath: browserPath, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/env', (route) => route.fulfill({ status: 200, json: {} }));
  await page.goto(studioUrl, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => localStorage.getItem('dss.workspace.v1'));
  await page.evaluate(() => {
    const workspace = JSON.parse(localStorage.getItem('dss.workspace.v1'));
    workspace.messages = Array.from({ length: 3 }, (_, index) => ({ id: `mouse-${index}`, role: 'user', content: `鼠标消息 ${index}` }));
    localStorage.setItem('dss.workspace.v1', JSON.stringify(workspace));
  });
  await page.reload({ waitUntil: 'networkidle' });
  const card = (id) => page.locator(`.ds-msg[data-message-id="${id}"]`);
  const order = () => page.locator('.ds-msg').evaluateAll((cards) => cards.map((item) => item.dataset.messageId));
  const dragTo = async (from, to) => {
    const rail = await card(from).locator('.ds-msg__rail').boundingBox();
    const target = await card(to).boundingBox();
    const start = { x: rail.x + rail.width / 2, y: rail.y + 20 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 8, start.y + 8, { steps: 3 });
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 15 });
    await page.waitForSelector(`.ds-msg.is-drop[data-message-id="${to}"]`);
  };

  const before = await card('mouse-1').boundingBox();
  await dragTo('mouse-0', 'mouse-2');
  await page.waitForTimeout(200);
  const moving = await card('mouse-1').boundingBox();
  assert.ok(moving.y < before.y - 10, 'desktop siblings move aside while dragging');
  assert.deepEqual(await order(), ['mouse-0', 'mouse-1', 'mouse-2'], 'desktop preview does not commit order');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('dss.workspace.v1')).messages.map((item) => item.id)), ['mouse-0', 'mouse-1', 'mouse-2']);
  await page.mouse.up();
  assert.deepEqual(await order(), ['mouse-1', 'mouse-2', 'mouse-0'], 'desktop drop commits preview order');
  assert.equal(await page.locator('.ds-native-drag-overlay').count(), 0, 'drop releases the desktop overlay');
  await page.locator('.ds-worktabs button').filter({ hasText: '请求体' }).click();
  await page.waitForFunction(() => {
    try { return JSON.parse(document.querySelector('.ds-codearea').value).messages[0].content === '鼠标消息 1'; }
    catch { return false; }
  });
  const preview = JSON.parse(await page.locator('.ds-codearea').inputValue());
  assert.deepEqual(preview.messages.map((message) => message.content), ['鼠标消息 1', '鼠标消息 2', '鼠标消息 0'], 'desktop reorder reaches the request body');
  await page.locator('.ds-worktabs button').filter({ hasText: '上下文' }).click();
  await page.waitForTimeout(200);

  await dragTo('mouse-0', 'mouse-1');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual(await order(), ['mouse-1', 'mouse-2', 'mouse-0'], 'cancelled desktop drag preserves order');
  assert.equal(await page.locator('.ds-msg.is-dragging, .ds-msg.is-drop').count(), 0, 'desktop cancel clears preview');
  assert.deepEqual(errors, []);
  console.log('PASS desktop pointer reflow, committed order and cancellation');
} finally {
  await browser.close();
}

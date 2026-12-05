import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { browserPath, mockUrl, studioUrl } from './browser-config.mjs';

const browser = await chromium.launch({ executablePath: browserPath, headless: true });
const errors = [];

async function setup(viewport, count, isMobile = true) {
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/env', (route) => route.fulfill({ status: 200, json: {} }));
  await page.goto(studioUrl, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => localStorage.getItem('dss.workspace.v1'));
  await page.evaluate(({ count, mockUrl }) => {
    const workspace = JSON.parse(localStorage.getItem('dss.workspace.v1'));
    workspace.messages = Array.from({ length: count }, (_, i) => ({ id: `touch-${i}`, role: 'system', content: `提示词 ${i}` }));
    workspace.endpoint.baseUrl = mockUrl;
    workspace.endpoint.model = 'mock-model';
    workspace.endpoint.stream = false;
    localStorage.setItem('dss.key.v1', 'mock-key');
    localStorage.setItem('dss.workspace.v1', JSON.stringify(workspace));
  }, { count, mockUrl });
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(await page.locator('.ds-msg').count(), count);
  assert.equal(await page.getByText('按住左侧手柄排序').isVisible(), true, 'touch sorting is discoverable');
  const client = await context.newCDPSession(page);
  return { context, page, client };
}

const order = (page) => page.locator('.ds-msg').evaluateAll((cards) => cards.map((card) => card.dataset.messageId));
const card = (page, id) => page.locator(`.ds-msg[data-message-id="${id}"]`);
async function point(locator) {
  const box = await locator.boundingBox();
  assert.ok(box, 'touch target has bounds');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function touch(client, type, position) {
  await client.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: position ? [{ ...position, id: 1 }] : [],
  });
}
async function begin(client, page, id) {
  const handle = card(page, id).locator('.ds-msg__grip');
  await handle.scrollIntoViewIfNeeded();
  const size = await handle.boundingBox();
  assert.ok(size.width >= 44 && size.height >= 44, 'visible touch handle is at least 44px');
  assert.equal(await handle.evaluate((el) => getComputedStyle(el).opacity), '1', 'handle does not depend on hover');
  const origin = await point(handle);
  await touch(client, 'touchStart', origin);
  assert.equal(await card(page, id).getAttribute('draggable'), 'false', 'native drag is suspended during touch');
  return origin;
}
async function move(client, page, origin, destination) {
  // A continuous gesture avoids an unrealistic teleport between two points.
  for (let step = 1; step <= 15; step += 1) {
    await touch(client, 'touchMove', {
      x: origin.x + (destination.x - origin.x) * step / 15,
      y: origin.y + (destination.y - origin.y) * step / 15,
    });
    await page.waitForTimeout(20);
  }
}
async function releaseTarget(client, page) {
  await page.evaluate(() => {
    document.addEventListener('pointerup', () => {
      window.__touchReleaseTarget = document.querySelector('.ds-msg.is-drop')?.getAttribute('data-message-id') ?? null;
    }, { capture: true, once: true });
  });
  await touch(client, 'touchEnd');
  return page.evaluate(() => window.__touchReleaseTarget);
}

try {
  {
    const { context, page, client } = await setup({ width: 390, height: 844 }, 4);
    const beforeSource = await card(page, 'touch-0').boundingBox();
    const beforeSibling = await card(page, 'touch-1').boundingBox();
    let origin = await begin(client, page, 'touch-0');
    const destination = await point(card(page, 'touch-2'));
    await move(client, page, origin, destination);
    await page.waitForSelector('.ds-msg.is-drop-after[data-message-id="touch-2"]');
    const movingSource = await card(page, 'touch-0').boundingBox();
    const movingSibling = await card(page, 'touch-1').boundingBox();
    assert.ok(Math.abs((movingSource.y - beforeSource.y) - (destination.y - origin.y)) < 5, 'original card follows the finger');
    assert.ok(movingSibling.y < beforeSibling.y - 10, 'sibling visibly moves aside before release');
    assert.deepEqual(await order(page), ['touch-0', 'touch-1', 'touch-2', 'touch-3'], 'drag preview leaves committed DOM order unchanged');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('dss.workspace.v1')).messages.map((m) => m.id)),
      ['touch-0', 'touch-1', 'touch-2', 'touch-3'], 'drag preview does not persist changes');
    await touch(client, 'touchEnd');
    assert.equal(await card(page, 'touch-0').getAttribute('draggable'), 'true', 'native desktop drag is restored');
    assert.deepEqual(await order(page), ['touch-1', 'touch-2', 'touch-0', 'touch-3'], 'downward touch drag inserts after target');

    await page.waitForTimeout(600);
    await page.locator('.ds-worktabs button').filter({ hasText: '请求体' }).tap();
    await page.waitForFunction(() => document.querySelector('.ds-codearea')?.value.length > 0, null, { timeout: 5000 });
    const preview = JSON.parse(await page.locator('.ds-codearea').inputValue());
    assert.deepEqual(preview.messages.map((message) => message.content), ['提示词 1', '提示词 2', '提示词 0', '提示词 3'], 'request preview preserves touch-drag order and content');
    await page.locator('.ds-worktabs button').filter({ hasText: '上下文' }).tap();
    let sent;
    await page.route('**/api/proxy', async (route) => {
      sent = JSON.parse(route.request().postDataJSON().body);
      await route.fulfill({ status: 200, json: { choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'stop' }] } });
    });
    await Promise.all([page.waitForResponse('**/api/proxy'), page.locator('.ds-mobile-actions .ds-send').tap()]);
    assert.deepEqual(sent.messages.map((message) => message.content), preview.messages.map((message) => message.content), 'actual request follows reordered preview');
    await page.getByRole('button', { name: '返回编辑' }).tap();

    origin = await begin(client, page, 'touch-0');
    await move(client, page, origin, await point(card(page, 'touch-1')));
    await page.waitForSelector('.ds-msg.is-drop-before[data-message-id="touch-1"]');
    await touch(client, 'touchEnd');
    assert.deepEqual(await order(page), ['touch-0', 'touch-1', 'touch-2', 'touch-3'], 'upward touch drag inserts before target');

    origin = await begin(client, page, 'touch-0');
    await move(client, page, origin, await point(card(page, 'touch-2')));
    await touch(client, 'touchCancel');
    assert.equal(await card(page, 'touch-0').getAttribute('draggable'), 'true', 'native drag is restored after cancellation');
    assert.deepEqual(await order(page), ['touch-0', 'touch-1', 'touch-2', 'touch-3'], 'cancel preserves order');
    assert.equal(await page.locator('.is-dragging, .is-drop').count(), 0, 'cancel clears drag feedback');

    origin = await begin(client, page, 'touch-0');
    await move(client, page, origin, { x: 385, y: 40 });
    await touch(client, 'touchEnd');
    assert.deepEqual(await order(page), ['touch-0', 'touch-1', 'touch-2', 'touch-3'], 'dropping outside the workspace cancels');

    await card(page, 'touch-0').locator('.ds-msg__grip').tap();
    assert.equal(await card(page, 'touch-0').locator('.ds-msg__menu').evaluate((el) => el.open), true, 'tap offers accessible move actions');
    await card(page, 'touch-0').getByRole('button', { name: '下移', exact: true }).tap();
    assert.deepEqual(await order(page), ['touch-1', 'touch-0', 'touch-2', 'touch-3'], 'tap fallback moves message');
    await card(page, 'touch-0').locator('.ds-msg__grip').focus();
    await page.keyboard.press('Enter');
    assert.equal(await card(page, 'touch-0').locator('.ds-msg__menu').evaluate((el) => el.open), true, 'keyboard can open the move menu after touch');
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowUp');
    assert.deepEqual(await order(page), ['touch-0', 'touch-1', 'touch-2', 'touch-3'], 'keyboard fallback moves message');
    await card(page, 'touch-0').locator('.ds-msg__grip').focus();
    await page.keyboard.press('ArrowDown');
    assert.deepEqual(await order(page), ['touch-1', 'touch-0', 'touch-2', 'touch-3'], 'keyboard can also move down');
    await context.close();
    console.log('PASS touch drag, cancellation, tap and keyboard fallbacks, request order');
  }

  {
    const { context, page, client } = await setup({ width: 320, height: 640 }, 14);
    const pane = page.locator('.ds-work__pane').first();
    const firstCard = card(page, 'touch-0');
    await firstCard.locator('.ds-msg__menu summary').tap();
    await firstCard.getByRole('button', { name: '以完整 JSON 编辑' }).tap();
    await firstCard.locator('textarea').fill('{');
    assert.equal(await firstCard.locator('.ds-msg__flag').count(), 2, 'invalid JSON shows both status flags');
    assert.equal(await firstCard.locator('.ds-msg__head').evaluate((head) => {
      const box = head.getBoundingClientRect();
      const controls = [...head.querySelectorAll('.ds-msg__grip, .ds-role-select, .ds-msg__index, .ds-msg__flag, .ds-msg__menu summary')]
        .map((node) => node.getBoundingClientRect());
      return controls.every((item, i) => item.left >= box.left - 1 && item.right <= box.right + 1 &&
        controls.every((other, j) => i === j || item.right <= other.left + 1 || other.right <= item.left + 1 || item.bottom <= other.top + 1 || other.bottom <= item.top + 1));
    }), true, 'handle and JSON status controls fit without overlap on a narrow screen');
    await firstCard.locator('textarea').fill('{"role":"system","content":"提示词 0"}');
    await firstCard.locator('.ds-msg__menu summary').tap();
    await firstCard.getByRole('button', { name: '切回普通编辑' }).tap();
    let origin = await begin(client, page, 'touch-0');
    const bounds = await pane.boundingBox();
    await move(client, page, origin, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height - 4 });
    await page.waitForFunction(() => document.querySelector('.ds-work__pane').scrollTop > 350, null, { timeout: 6000 });
    assert.ok(await page.locator('.ds-msg.is-drop').count(), 'auto-scroll selects a later target');
    const target = await releaseTarget(client, page);
    assert.ok(target && target !== 'touch-0', 'release indicates a later target');
    const after = await order(page);
    assert.equal(after.indexOf('touch-0'), Number(target.split('-')[1]), 'long drag inserts at the indicated position');
    assert.equal(new Set(after).size, 14, 'long drag preserves every message');
    await page.waitForFunction((expected) => JSON.parse(localStorage.getItem('dss.workspace.v1')).messages.map((m) => m.id).join(',') === expected, after.join(','));
    await page.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(await order(page), after, 'reordered messages survive refresh');

    origin = await begin(client, page, 'touch-0');
    const fromScroll = await pane.evaluate((el) => el.scrollTop);
    const upperBounds = await pane.boundingBox();
    await move(client, page, origin, { x: upperBounds.x + upperBounds.width / 2, y: upperBounds.y + 4 });
    await page.waitForFunction((start) => document.querySelector('.ds-work__pane').scrollTop < start - 100, fromScroll, { timeout: 6000 });
    assert.ok(await page.locator('.ds-msg.is-drop').count(), 'upward auto-scroll selects an earlier target');
    const upperTarget = await releaseTarget(client, page);
    assert.ok(upperTarget && after.indexOf(upperTarget) < after.indexOf('touch-0'), 'release indicates an earlier target');
    const afterUp = await order(page);
    assert.equal(afterUp.indexOf('touch-0'), after.indexOf(upperTarget), 'upward long drag inserts at the indicated position');

    await pane.evaluate((el) => { el.scrollTop = 0; });
    const start = await point(card(page, 'touch-1').locator('.ds-msg__rail'));
    await touch(client, 'touchStart', start);
    await touch(client, 'touchMove', { x: start.x, y: start.y - 110 });
    await touch(client, 'touchEnd');
    await page.waitForTimeout(300);
    assert.ok(await pane.evaluate((el) => el.scrollTop) > 20, 'ordinary swipe outside the handle still scrolls');
    assert.deepEqual(await order(page), afterUp, 'ordinary scrolling never reorders');
    await context.close();
    console.log('PASS edge auto-scroll, persistence and ordinary touch scrolling');
  }

  {
    const { context, page, client } = await setup({ width: 844, height: 390 }, 4);
    const pane = page.locator('.ds-work__pane').first();
    const bounds = await pane.boundingBox();
    const origin = await begin(client, page, 'touch-0');
    await move(client, page, origin, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height - 4 });
    await page.waitForSelector('.ds-msg.is-drop', { timeout: 6000 });
    const target = await releaseTarget(client, page);
    assert.ok(target, 'landscape release has an indicated target');
    assert.equal((await order(page)).indexOf('touch-0'), Number(target.split('-')[1]), 'landscape drag reorders');
    await context.close();
    console.log('PASS short landscape touch drag');
  }
  {
    const { context, page, client } = await setup({ width: 1440, height: 900 }, 3, false);
    const origin = await begin(client, page, 'touch-0');
    await move(client, page, origin, await point(card(page, 'touch-2')));
    await page.waitForSelector('.ds-msg.is-drop-after[data-message-id="touch-2"]');
    await touch(client, 'touchEnd');
    assert.deepEqual(await order(page), ['touch-1', 'touch-2', 'touch-0'], 'wide touchscreen keeps touch drag');
    await context.close();
    console.log('PASS wide touchscreen drag');
  }
  {
    const { context, page, client } = await setup({ width: 390, height: 844 }, 3);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await card(page, 'touch-1').evaluate((el) => { el.style.minHeight = '190px'; });
    const before = await card(page, 'touch-1').boundingBox();
    const origin = await begin(client, page, 'touch-0');
    const destination = await point(card(page, 'touch-1'));
    await move(client, page, origin, destination);
    const after = await card(page, 'touch-1').boundingBox();
    assert.ok(after.y < before.y - 10, 'different-height sibling moves aside under reduced motion');
    assert.equal(await card(page, 'touch-1').evaluate((el) => getComputedStyle(el).transitionDuration), '0s', 'reduced-motion reflow is immediate');
    assert.deepEqual(await order(page), ['touch-0', 'touch-1', 'touch-2']);
    await touch(client, 'touchCancel');
    assert.equal(await card(page, 'touch-1').evaluate((el) => getComputedStyle(el).transform), 'none', 'cancel clears preview transforms');
    assert.deepEqual(await order(page), ['touch-0', 'touch-1', 'touch-2']);
    const again = await begin(client, page, 'touch-0');
    await move(client, page, again, await point(card(page, 'touch-1')));
    await touch(client, 'touchEnd');
    assert.deepEqual(await order(page), ['touch-1', 'touch-0', 'touch-2'], 'different-height cards commit correctly on immediate re-drag');
    await context.close();
    console.log('PASS reduced motion, different heights and preview cancellation');
  }
  {
    const { context, page, client } = await setup({ width: 1440, height: 900 }, 3, false);
    let finishResponse;
    const responseGate = new Promise((resolve) => { finishResponse = resolve; });
    await page.route('**/api/proxy', async (route) => {
      await responseGate;
      await route.fulfill({ status: 200, json: { choices: [{ message: { role: 'assistant', content: '并发响应' }, finish_reason: 'stop' }] } });
    });
    const origin = await begin(client, page, 'touch-0');
    await move(client, page, origin, await point(card(page, 'touch-2')));
    assert.equal(await page.locator('[data-touch-source]').count(), 1, 'preview is active before request');
    const requestPromise = page.waitForRequest('**/api/proxy');
    await page.locator('.ds-topbar .ds-send').evaluate((button) => button.click());
    const request = await requestPromise;
    const requestBody = JSON.parse(request.postDataJSON().body);
    assert.deepEqual(requestBody.messages.map((item) => item.content), ['提示词 0', '提示词 1', '提示词 2'], 'sending during preview uses committed order');
    await page.waitForFunction(() => document.querySelector('.ds-topbar .ds-send')?.textContent.includes('停止'));
    finishResponse();
    await page.waitForFunction(() => document.querySelectorAll('.ds-msg').length === 4);
    assert.equal(await page.locator('[data-touch-source]').count(), 0, 'concurrent response cancels stale preview');
    await touch(client, 'touchEnd');
    const actual = await order(page);
    assert.deepEqual(actual.slice(0, 3), ['touch-0', 'touch-1', 'touch-2'], 'concurrent append keeps committed order');
    assert.ok(actual[3].startsWith('auto-'), 'concurrent assistant response is preserved');
    const resizeOrigin = await begin(client, page, 'touch-0');
    await move(client, page, resizeOrigin, await point(card(page, 'touch-2')));
    await page.setViewportSize({ width: 1350, height: 900 });
    await page.waitForFunction(() => !document.querySelector('[data-touch-source]'));
    await touch(client, 'touchEnd');
    assert.deepEqual(await order(page), actual, 'viewport change cancels preview without losing the response');
    await context.close();
    console.log('PASS response append during touch preview');
  }
  assert.deepEqual(errors, [], 'no uncaught browser errors');
} finally {
  await browser.close();
}

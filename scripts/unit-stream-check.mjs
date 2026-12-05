import assert from 'node:assert/strict';
import { build } from 'vite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-stream-'));
await build({ configFile: false, logLevel: 'silent', build: { lib: { entry: path.resolve('src/lib/api.ts'), formats: ['es'], fileName: 'api' }, outDir, emptyOutDir: true, minify: false, target: 'node22' } });
fs.writeFileSync(path.join(outDir, 'package.json'), '{"type":"module"}');
const { runChatRequest, ApiError } = await import(pathToFileURL(path.join(outDir, 'api.js')).href);
let respond;
globalThis.fetch = async (url) => url === '/api/env'
  ? new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  : respond();
const endpoint = { protocol: 'openai-chat', baseUrl: 'http://mock.local', path: '/chat/completions', method: 'POST', model: 'mock', apiKey: '', stream: true, headers: [] };
const stream = (text) => {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3));
    controller.close();
  } }), { headers: { 'content-type': 'text/event-stream' } });
};
const run = async (override = {}) => {
  const events = [];
  const outcome = await runChatRequest({ endpoint: { ...endpoint, ...override }, body: '{}', signal: new AbortController().signal, onEvent: (event) => events.push(event) });
  return { outcome, events };
};
const tests = [];
async function test(name, fn) { try { await fn(); tests.push('PASS ' + name); } catch (error) { tests.push('FAIL ' + name + ': ' + error.message); } }
await test('fragmented UTF-8 and multiline SSE data', async () => {
  respond = () => stream('event: message\r\ndata: {"choices":[\r\ndata: {"delta":{"content":"你好"}}]}\r\n\r\ndata: {"choices":[{"finish_reason":"stop"}]}\r\n\r\ndata: [DONE]\r\n\r\n');
  const { outcome } = await run(); assert.equal(outcome.content, '你好'); assert.equal(outcome.finishReason, 'stop');
});
await test('malformed-only SSE is an error', async () => {
  respond = () => stream('data: {broken}\n\n');
  await assert.rejects(run(), (error) => error instanceof ApiError && /流|响应/.test(error.message));
});
await test('malformed SSE followed by DONE is an error', async () => {
  respond = () => stream('data: {broken}\n\ndata: [DONE]\n\n');
  await assert.rejects(run(), (error) => error instanceof ApiError && /流|响应/.test(error.message));
});
await test('truncated SSE is an error after partial content', async () => {
  respond = () => stream('data: {"choices":[{"delta":{"content":"半截"}}]}\n\n');
  const events = [];
  await assert.rejects(runChatRequest({ endpoint, body: '{}', signal: new AbortController().signal, onEvent: (event) => events.push(event) }), (error) => error instanceof ApiError && /结束|中断|不完整/.test(error.message));
  assert.ok(events.some((event) => event.type === 'delta' && event.content === '半截'));
});
await test('finish reason permits a stream without DONE', async () => {
  respond = () => stream('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');
  const { outcome } = await run(); assert.equal(outcome.content, 'ok'); assert.equal(outcome.finishReason, 'stop');
});
await test('HTTP error is surfaced', async () => {
  respond = () => new Response('{"error":{"message":"rate limited"}}', { status: 429, headers: { 'content-type': 'application/json' } });
  await assert.rejects(run(), (error) => error instanceof ApiError && error.status === 429 && error.body.includes('rate limited'));
});
await test('unrecognized JSON response is an error', async () => {
  respond = () => new Response('null', { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(run(), (error) => error instanceof ApiError && /格式无法识别/.test(error.message));
});
await test('stream error preserves raw frames', async () => {
  respond = () => stream('data: {"error":{"message":"provider failed"}}\n\n');
  const events = [];
  await assert.rejects(runChatRequest({ endpoint, body: '{}', signal: new AbortController().signal, onEvent: (event) => events.push(event) }), (error) => error instanceof ApiError && /provider failed/.test(error.message));
  assert.ok(events.some((event) => event.type === 'raw' && event.text.includes('provider failed')));
});
await test('network error is surfaced', async () => {
  respond = () => { throw new TypeError('connection lost'); };
  await assert.rejects(run(), (error) => error instanceof ApiError && error.message.includes('connection lost'));
});
console.log(JSON.stringify({ tests, failures: tests.filter((test) => test.startsWith('FAIL')) }, null, 2));
if (tests.some((test) => test.startsWith('FAIL'))) process.exitCode = 1;

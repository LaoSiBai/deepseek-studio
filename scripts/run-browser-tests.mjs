import { spawn } from 'node:child_process';
import path from 'node:path';

// The suite owns these loopback servers and never contacts a real provider.
const env = { ...process.env, STUDIO_URL: 'http://127.0.0.1:5300/', MOCK_URL: 'http://127.0.0.1:5399' };
const serverArgs = [path.resolve('node_modules/vite/bin/vite.js')];
if (process.argv.includes('--production')) serverArgs.push('preview');
serverArgs.push('--host', '127.0.0.1', '--port', '5300', '--strictPort');
const children = [
  spawn(process.execPath, serverArgs, { cwd: process.env.STUDIO_TEST_ROOT || process.cwd(), stdio: 'inherit', windowsHide: true, env }),
  spawn(process.execPath, ['scripts/mock-server.mjs'], { stdio: 'inherit', windowsHide: true, env: { ...env, PORT: '5399' } }),
];
const stop = () => { for (const child of children) child.kill(); };
process.once('SIGINT', () => { stop(); process.exit(130); });
process.once('SIGTERM', () => { stop(); process.exit(143); });
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (children.some((child) => child.exitCode !== null || child.signalCode !== null)) throw new Error('A test server exited before startup; check ports 5300 and 5399.');
    try {
      await Promise.all([fetch(env.STUDIO_URL), fetch(env.MOCK_URL)]);
      ready = true;
      break;
    } catch { await new Promise((resolve) => setTimeout(resolve, 200)); }
  }
  if (!ready) throw new Error('Local test servers did not start.');
  if (process.argv.includes('--production')) {
    const response = await fetch(new URL('version.json', env.STUDIO_URL));
    if (!response.ok) throw new Error('Production build has no version metadata.');
    const version = await response.json();
    if (!version.revision || (process.env.EXPECTED_BUILD_REVISION && version.revision !== process.env.EXPECTED_BUILD_REVISION)) {
      throw new Error('Production build revision does not match the expected commit.');
    }
    console.log('Production build revision: ' + version.revision);
  }
  let tests = [
    'scripts/ui-smoke-2.mjs',
    'scripts/ui-mobile-check.mjs',
    'scripts/ui-touch-reorder-check.mjs',
    'scripts/ui-mouse-reorder-check.mjs',
    'scripts/ui-motion-check.mjs',
    'scripts/ui-robustness-check.mjs',
    'scripts/ui-protocols-check.mjs',
    'scripts/ui-imagegen-check.mjs',
    'scripts/ui-files-check.mjs',
  ];
  if (process.argv.includes('--performance')) tests.push('scripts/ui-performance-check.mjs', 'scripts/ui-stress-check.mjs');
  const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice('--only='.length);
  if (only) {
    tests = tests.filter((file) => file.endsWith(only));
    if (!tests.length) throw new Error('No browser test matched: ' + only);
  }
  for (const file of tests) {
    console.log('\nRUN ' + file);
    const test = spawn(process.execPath, [file], { stdio: 'inherit', windowsHide: true, env });
    const code = await new Promise((resolve, reject) => { test.once('error', reject); test.once('exit', (exitCode) => resolve(exitCode)); });
    if (code !== 0) throw new Error(file + ' failed (exit ' + code + ')');
    console.log('PASS ' + file);
  }
} finally { stop(); }

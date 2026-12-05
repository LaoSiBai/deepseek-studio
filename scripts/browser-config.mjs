import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';

const candidates = process.platform === 'win32'
  ? ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']
  : process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
export const browserPath = process.env.CHROME_PATH || candidates.find(existsSync) || candidates[0];
export const studioUrl = process.env.STUDIO_URL || 'http://127.0.0.1:5300/';
export const mockUrl = process.env.MOCK_URL || 'http://127.0.0.1:5399';
export const temporaryPath = (name) => path.join(os.tmpdir(), name);

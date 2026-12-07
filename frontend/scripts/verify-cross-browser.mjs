/**
 * Verificação automatizada de compatibilidade entre navegadores (RNF05, RNF13).
 *
 * Sobe `vite preview` sobre `frontend/dist` e valida o carregamento da aplicação
 * nos navegadores instalados localmente (Chrome, Edge e Firefox).
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');
const PORT = 4174;
const BASE_URL = `http://127.0.0.1:${PORT}/`;

const BROWSER_CANDIDATES = {
  Chrome: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ],
  Edge: [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/microsoft-edge',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ],
  Firefox: [
    'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
    '/usr/bin/firefox',
    '/Applications/Firefox.app/Contents/MacOS/firefox',
  ],
};

function findBrowser(name) {
  for (const candidate of BROWSER_CANDIDATES[name] || []) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.text();
    } catch {
      // aguarda servidor subir
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timeout aguardando ${url}`);
}

function testChromium(exePath, name) {
  const res = spawnSync(
    exePath,
    ['--headless=new', '--disable-gpu', '--virtual-time-budget=3000', '--dump-dom', BASE_URL],
    { encoding: 'utf-8', timeout: 15000 },
  );
  const stdout = res.stdout || '';
  const hasRootContent = stdout.includes('ErgoAI') || stdout.includes('id="root"');
  return {
    browser: name,
    executable: exePath,
    installed: true,
    exitCode: res.status,
    renderedErgoAI: stdout.includes('ErgoAI'),
    hasRootElement: hasRootContent,
    passed: res.status === 0 && stdout.includes('ErgoAI'),
  };
}

function testFirefox(exePath) {
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'ergoai-ff-'));
  const shotPath = path.join(tmpProfile, 'ff-check.png');
  try {
    const res = spawnSync(
      exePath,
      ['--headless', '-no-remote', '-profile', tmpProfile, `--screenshot=${shotPath}`, BASE_URL],
      { encoding: 'utf-8', timeout: 20000 },
    );
    const screenshotOk = fs.existsSync(shotPath) && fs.statSync(shotPath).size > 1000;
    return {
      browser: 'Firefox',
      executable: exePath,
      installed: true,
      exitCode: res.status,
      screenshotBytes: screenshotOk ? fs.statSync(shotPath).size : 0,
      passed: res.status === 0 && screenshotOk,
    };
  } finally {
    fs.rmSync(tmpProfile, { recursive: true, force: true });
  }
}

async function main() {
  const viteBin = path.join(FRONTEND_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const server = spawn(
    process.execPath,
    [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    {
      cwd: FRONTEND_DIR,
      stdio: 'ignore',
    },
  );

  try {
    const html = await waitForServer(BASE_URL);
    const results = [];

    for (const name of ['Chrome', 'Edge']) {
      const exe = findBrowser(name);
      if (!exe) {
        results.push({ browser: name, installed: false, passed: false });
      } else {
        results.push(testChromium(exe, name));
      }
    }

    const ffExe = findBrowser('Firefox');
    if (!ffExe) {
      results.push({ browser: 'Firefox', installed: false, passed: false });
    } else {
      results.push(testFirefox(ffExe));
    }

    const report = {
      platform: os.platform(),
      arch: os.arch(),
      url: BASE_URL,
      htmlTitlePresent: html.includes('ErgoAI'),
      browsers: results,
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

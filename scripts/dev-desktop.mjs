import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const CLIENT_DIR = path.join(ROOT_DIR, 'client');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DEV_DATA_DIR = process.env.WTJ_DATA_DIR
  ? path.resolve(process.env.WTJ_DATA_DIR)
  : path.join(DATA_DIR, 'dev-profile');
const LOG_FILE = path.join(DATA_DIR, 'dev-launcher.log');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(DEV_DATA_DIR, { recursive: true });

function writeLog(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try {
    fs.appendFileSync(LOG_FILE, `${line}\n`);
  } catch {
    // Ignore log write failure
  }
}

function bindEphemeralServer(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, host, () => {
      const addr = server.address();
      if (!addr || typeof addr !== 'object') {
        server.close(() => reject(new Error('Could not allocate free TCP port.')));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

async function allocateTwoFreePorts() {
  const first = await bindEphemeralServer('127.0.0.1');
  try {
    const second = await bindEphemeralServer('127.0.0.1');
    const ports = [first.port, second.port];
    await Promise.all([
      new Promise((r) => first.server.close(r)),
      new Promise((r) => second.server.close(r)),
    ]);
    return ports;
  } catch (err) {
    await new Promise((r) => first.server.close(r));
    throw err;
  }
}

function resolveElectronBinary() {
  try {
    const resolved = require('electron');
    if (typeof resolved === 'string' && fs.existsSync(resolved)) {
      return resolved;
    }
  } catch {
    // Fall back to manual path checks
  }
  const winBin = path.join(ROOT_DIR, 'node_modules', 'electron', 'dist', 'electron.exe');
  if (fs.existsSync(winBin)) return winBin;
  const macBin = path.join(
    ROOT_DIR,
    'node_modules',
    'electron',
    'dist',
    'Electron.app',
    'Contents',
    'MacOS',
    'Electron'
  );
  if (fs.existsSync(macBin)) return macBin;
  const unixBin = path.join(ROOT_DIR, 'node_modules', 'electron', 'dist', 'electron');
  if (fs.existsSync(unixBin)) return unixBin;
  throw new Error('Electron binary not found in node_modules/electron. Run "npm install" first.');
}

function resolveViteEntrypoint() {
  const viteBin = path.join(CLIENT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  if (fs.existsSync(viteBin)) return viteBin;
  throw new Error('Vite not found in client/node_modules. Run "npm --prefix client install" first.');
}

async function waitForUrl(url, isChildDead, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isChildDead()) {
      throw new Error('Vite dev server exited before becoming ready.');
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (res.status >= 200 && res.status < 500) {
        return;
      }
    } catch {
      // Keep polling until ready
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${url}`);
}

function killProcessTree(child, { force = true } = {}) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      const args = force
        ? ['/pid', String(child.pid), '/t', '/f']
        : ['/pid', String(child.pid), '/t'];
      spawnSync('taskkill', args, {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 4000,
      });
      return;
    } catch {
      // Fall back to direct kill
    }
  }
  try {
    child.kill('SIGTERM');
  } catch {
    // Ignore kill error
  }
}

async function main() {
  const electronBin = resolveElectronBinary();
  const viteEntry = resolveViteEntrypoint();
  const [apiPort, vitePort] = await allocateTwoFreePorts();
  const devUrl = `http://127.0.0.1:${vitePort}`;
  const apiTarget = `http://127.0.0.1:${apiPort}`;

  writeLog(`Starting Wavy Trade Journal [DEV]`);
  writeLog(`Isolated data dir: ${DEV_DATA_DIR}`);
  writeLog(`Vite HMR server:   ${devUrl}`);
  writeLog(`Embedded API port: ${apiTarget}`);

  let viteExited = false;
  let viteExitCode = null;
  let electronProc = null;
  let shuttingDown = false;

  const viteEnv = {
    ...process.env,
    WTJ_VITE_HOST: '127.0.0.1',
    WTJ_VITE_PORT: String(vitePort),
    WTJ_API_TARGET: apiTarget,
  };

  const viteProc = spawn(process.execPath, [viteEntry], {
    cwd: CLIENT_DIR,
    env: viteEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const forwardStream = (prefix, stream, isError = false) => {
    stream.on('data', (chunk) => {
      const text = chunk.toString();
      if (isError) {
        process.stderr.write(text);
      } else {
        process.stdout.write(text);
      }
      try {
        fs.appendFileSync(LOG_FILE, `${prefix}${text}`);
      } catch {
        // Ignore log write failure
      }
    });
  };

  forwardStream('[vite] ', viteProc.stdout, false);
  forwardStream('[vite:err] ', viteProc.stderr, true);

  viteProc.on('exit', (code) => {
    viteExited = true;
    viteExitCode = code;
    if (!shuttingDown) {
      writeLog(`Vite dev server exited unexpectedly (code ${code ?? 'unknown'})`);
    }
  });

  const cleanup = ({ gracefulElectron = false } = {}) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (gracefulElectron && electronProc && electronProc.exitCode === null) {
      killProcessTree(electronProc, { force: false });
      if (electronProc.exitCode === null) {
        killProcessTree(electronProc, { force: true });
      }
    } else {
      killProcessTree(electronProc, { force: true });
    }
    killProcessTree(viteProc, { force: true });
  };

  process.on('SIGINT', () => {
    cleanup({ gracefulElectron: true });
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup({ gracefulElectron: true });
    process.exit(0);
  });

  try {
    await waitForUrl(devUrl, () => viteExited);
    writeLog(`Vite ready — launching Electron desktop window...`);

    const electronEnv = {
      ...process.env,
      WTJ_DATA_DIR: DEV_DATA_DIR,
      WTJ_PORT: String(apiPort),
      WTJ_DEV_URL: devUrl,
    };
    delete electronEnv.ELECTRON_RUN_AS_NODE;

    electronProc = spawn(electronBin, [ROOT_DIR], {
      cwd: ROOT_DIR,
      env: electronEnv,
      stdio: 'inherit',
    });

    const exitCode = await new Promise((resolve, reject) => {
      electronProc.on('error', reject);
      electronProc.on('exit', (code) => resolve(code ?? 0));
    });

    writeLog(`Electron window closed (exit code ${exitCode}). Stopping Vite...`);
    cleanup();
    process.exit(exitCode);
  } catch (err) {
    cleanup();
    writeLog(`FATAL: ${err?.stack || String(err)}${viteExitCode !== null ? ` (vite exit ${viteExitCode})` : ''}`);
    process.exit(1);
  }
}

main();

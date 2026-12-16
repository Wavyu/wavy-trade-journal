import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const LOG_FILE = path.join(DATA_DIR, 'launcher.log');
const SERVER_LOG = path.join(DATA_DIR, 'server.log');
const APP_URL = 'http://localhost:3001';
const HEALTH_URL = `${APP_URL}/api/health`;

const PRIVATE_DATA_DIR =
  process.env.WTJ_DATA_DIR ||
  process.env.APEXSWING_DATA_DIR ||
  (process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'WavyTradeJournal')
    : path.join(os.homedir(), '.wavy-trade-journal'));

fs.mkdirSync(DATA_DIR, { recursive: true });

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFileSync(LOG_FILE, line);
}

function migrateWorkspaceDataToPrivateDir() {
  const targetDb = path.join(PRIVATE_DATA_DIR, 'journal.db');
  const targetUploads = path.join(PRIVATE_DATA_DIR, 'uploads');
  const sourceDb = path.join(DATA_DIR, 'journal.db');
  const sourceUploads = path.join(DATA_DIR, 'uploads');

  fs.mkdirSync(PRIVATE_DATA_DIR, { recursive: true });
  fs.mkdirSync(targetUploads, { recursive: true });

  if (!fs.existsSync(targetDb) && fs.existsSync(sourceDb)) {
    log(`Migrating workspace DB to private data directory: ${PRIVATE_DATA_DIR}`);
    try {
      const tempDb = new DatabaseSync(sourceDb);
      tempDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      tempDb.close();
    } catch (err) {
      log(`WAL checkpoint warning (continuing copy): ${err?.message || String(err)}`);
    }
    fs.copyFileSync(sourceDb, targetDb);

    const sourceIbkr = path.join(DATA_DIR, 'ibkr-flex.json');
    const targetIbkr = path.join(PRIVATE_DATA_DIR, 'ibkr-flex.json');
    if (fs.existsSync(sourceIbkr) && !fs.existsSync(targetIbkr)) {
      fs.copyFileSync(sourceIbkr, targetIbkr);
    }

    if (fs.existsSync(sourceUploads)) {
      for (const file of fs.readdirSync(sourceUploads)) {
        const srcFile = path.join(sourceUploads, file);
        const dstFile = path.join(targetUploads, file);
        if (fs.statSync(srcFile).isFile() && !fs.existsSync(dstFile)) {
          fs.copyFileSync(srcFile, dstFile);
        }
      }
    }
  }
}

async function isHealthy() {
  try {
    const res = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  const noBrowser = process.argv.includes('--no-browser');
  migrateWorkspaceDataToPrivateDir();
  let healthy = await isHealthy();

  if (!healthy) {
    log(`Server not running; spawning detached server/index.js with private data dir: ${PRIVATE_DATA_DIR}`);
    const logFd = fs.openSync(SERVER_LOG, 'a');
    const child = spawn(process.execPath, [path.join(ROOT_DIR, 'server', 'index.js')], {
      cwd: ROOT_DIR,
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
      env: {
        ...process.env,
        WTJ_DATA_DIR: PRIVATE_DATA_DIR,
        APEXSWING_DATA_DIR: PRIVATE_DATA_DIR,
      },
    });
    child.unref();
    fs.closeSync(logFd);

    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      if (await isHealthy()) {
        healthy = true;
        break;
      }
    }
  } else {
    log('Server already healthy on port 3001');
  }

  if (!healthy) {
    log('ERROR: Server failed health check within 10s');
    console.error('Server failed health check within 10s. Check data/server.log');
    process.exit(1);
  }

  log('Server healthy at ' + APP_URL);

  if (!noBrowser) {
    log('Opening browser at ' + APP_URL);
    const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', APP_URL], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    browser.unref();
  }
}

main().catch((err) => {
  log('FATAL: ' + (err?.stack || String(err)));
  console.error(err);
  process.exit(1);
});

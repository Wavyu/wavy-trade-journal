import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const PRIVATE_DATA_DIR =
  process.env.WTJ_DATA_DIR ||
  process.env.APEXSWING_DATA_DIR ||
  (process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'WavyTradeJournal')
    : path.join(os.homedir(), '.wavy-trade-journal'));

const candidatePidFiles = Array.from(
  new Set([
    path.join(PRIVATE_DATA_DIR, 'server.pid'),
    path.join(ROOT_DIR, 'data', 'server.pid'),
  ])
);

let stoppedAny = false;
for (const pidFile of candidatePidFiles) {
  if (!fs.existsSync(pidFile)) continue;
  stoppedAny = true;

  const raw = fs.readFileSync(pidFile, 'utf8').trim();
  const pid = Number(raw);

  if (Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(pid);
      console.log(`Stopped server process (PID ${pid}) from ${pidFile}.`);
    } catch (err) {
      if (err && err.code === 'ESRCH') {
        console.log(`Process ${pid} already exited.`);
      } else {
        throw err;
      }
    }
  }

  try {
    fs.unlinkSync(pidFile);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
}

if (!stoppedAny) {
  console.log('No server.pid found; server may already be stopped.');
}

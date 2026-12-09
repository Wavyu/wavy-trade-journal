import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PID_FILE = path.join(ROOT_DIR, 'data', 'server.pid');

if (!fs.existsSync(PID_FILE)) {
  console.log('No server.pid found; server may already be stopped.');
  process.exit(0);
}

const raw = fs.readFileSync(PID_FILE, 'utf8').trim();
const pid = Number(raw);

if (Number.isInteger(pid) && pid > 0) {
  try {
    process.kill(pid);
    console.log(`Stopped server process (PID ${pid}).`);
  } catch (err) {
    if (err && err.code === 'ESRCH') {
      console.log(`Process ${pid} already exited.`);
    } else {
      throw err;
    }
  }
}

try {
  fs.unlinkSync(PID_FILE);
} catch (err) {
  if (!err || err.code !== 'ENOENT') throw err;
}

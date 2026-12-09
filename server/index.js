import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { DATA_DIR, db, IS_EXTERNAL_DATA_DIR, RUNTIME_DIR, ROOT_DIR, UPLOADS_DIR } from './db.js';
import { ensureBlankPortfolioConfig } from './seed.js';
import portfolioRouter from './routes/portfolio.js';
import tradesRouter from './routes/trades.js';
import backupRouter from './routes/backup.js';
import ibkrRouter from './routes/ibkr.js';
import marketRouter from './routes/market.js';
import notesRouter from './routes/notes.js';

export function createApp() {
  ensureBlankPortfolioConfig(db);

  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '25mb' }));
  app.use('/uploads', express.static(UPLOADS_DIR));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.use('/api/portfolio', portfolioRouter);
  app.use('/api/trades', tradesRouter);
  app.use('/api/backup', backupRouter);
  app.use('/api/ibkr', ibkrRouter);
  app.use('/api/market', marketRouter);
  app.use('/api/monthly-notes', notesRouter);

  app.post('/api/uploads', (req, res) => {
    const { dataUrl, filename = 'chart.png' } = req.body || {};
    if (!dataUrl || typeof dataUrl !== 'string') {
      return res.status(400).json({ error: 'dataUrl is required' });
    }

    const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/i.exec(dataUrl);
    if (!match) {
      return res.status(400).json({ error: 'Unsupported image format. Use PNG, JPEG, WEBP, or GIF.' });
    }

    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const safeStem = path
      .basename(String(filename), path.extname(String(filename)))
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 32) || 'chart';
    const outName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safeStem}.${ext}`;
    const outPath = path.join(UPLOADS_DIR, outName);

    fs.writeFileSync(outPath, Buffer.from(match[2], 'base64'));
    res.status(201).json({ path: `/uploads/${outName}` });
  });

  const clientDist = path.join(ROOT_DIR, 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  return app;
}

export async function startServer({
  port = Number(process.env.PORT || 3001),
  host = '127.0.0.1',
  writePidFile = false,
} = {}) {
  const app = createApp();

  const server = await new Promise((resolve, reject) => {
    const srv = app.listen(port, host, () => resolve(srv));
    srv.on('error', reject);
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const pidDir = IS_EXTERNAL_DATA_DIR ? DATA_DIR : RUNTIME_DIR;
  const pidPath = path.join(pidDir, 'server.pid');

  if (writePidFile) {
    fs.writeFileSync(pidPath, String(process.pid));
  }

  let closed = false;
  const close = () =>
    new Promise((resolve) => {
      if (closed) {
        resolve();
        return;
      }
      closed = true;
      server.close(() => {
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
          // Ignore checkpoint errors during shutdown
        }
        try {
          db.close();
        } catch {
          // Ignore already-closed db
        }
        if (writePidFile && fs.existsSync(pidPath)) {
          try {
            fs.unlinkSync(pidPath);
          } catch {
            // Ignore cleanup failure
          }
        }
        resolve();
      });
    });

  return {
    app,
    server,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close,
  };
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  startServer({ writePidFile: true })
    .then(({ url }) => {
      console.log(`Trading Journal API listening on ${url}`);
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

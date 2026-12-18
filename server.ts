/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { registerIntervalsRoutes } from './server/intervalsApp.mjs';
import { registerStravaRoutes } from './server/stravaApp.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  registerIntervalsRoutes(app);
  registerStravaRoutes(app);

  // Standalone Privacy Policy route (for direct linking & OAuth registration)
  app.get(['/privacy', '/privacy/'], (_req, res) => {
    const filePath =
      process.env.NODE_ENV === 'production'
        ? path.resolve(__dirname, 'dist', 'privacy.html')
        : path.resolve(__dirname, 'public', 'privacy.html');
    res.sendFile(filePath);
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Chasse Patate] Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[Chasse Patate] Fatal startup error:', err);
  process.exit(1);
});

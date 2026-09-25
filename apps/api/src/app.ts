import { existsSync } from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import { config } from './config.js';
import { adminErrors, adminRouter } from './admin.js';
import { authRouter, requireUser, sessionMiddleware } from './auth.js';
import { api, errorHandler } from './routes.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const allowedHosts = new Set([...LOCAL_HOSTS, ...(process.env.VNM_ALLOWED_HOSTS ?? '').split(',').filter(Boolean)]);

/**
 * Request guards in front of the session login (auth.ts):
 * - Host header check blocks DNS-rebinding attacks from other websites (add names with VNM_ALLOWED_HOSTS).
 * - Custom header on state-changing requests blocks cross-site form posts (CSRF), on top of the
 *   SameSite=Strict session cookie: browsers cannot send it cross-origin without a CORS preflight,
 *   which we never allow.
 */
function localOnly(req: Request, res: Response, next: NextFunction) {
  if (!allowedHosts.has(req.hostname)) return res.status(403).json({ error: 'Host not allowed' });
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('x-vnm-request') !== '1') {
    return res.status(403).json({ error: 'Missing X-VNM-Request header' });
  }
  next();
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy);
  app.use(localOnly);
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', sessionMiddleware);
  // Public: signup, login, logout, "who am I". Everything else needs a logged-in user.
  app.use('/api/auth', authRouter);
  app.use('/api', requireUser);
  app.use('/api/admin', adminRouter, adminErrors);
  app.use('/api', api);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  if (existsSync(config.webDist)) {
    app.use(express.static(config.webDist));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile('index.html', { root: config.webDist }));
  }
  app.use(errorHandler);
  return app;
}

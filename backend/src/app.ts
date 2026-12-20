import cors from 'cors';
import express from 'express';
import { config } from './config.js';
import type { AppContext } from './context.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createRouter } from './routes/index.js';

export function createApp(ctx: AppContext): express.Express {
  const app = express();
  app.use(
    cors({
      origin: config.corsOrigin.split(',').map((value) => value.trim()),
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', createRouter(ctx));
  app.use(errorHandler);
  return app;
}

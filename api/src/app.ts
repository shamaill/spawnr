import express, { type Express } from 'express';
import { createWebhookRouter, type WebhookDependencies } from './webhooks/route.js';

export interface AppDependencies {
  /** Rejects when the database cannot be reached. */
  checkDatabase: () => Promise<void>;
  webhooks: WebhookDependencies;
}

// The dependencies are passed in, so tests can run without a real database.
export function createApp({ checkDatabase, webhooks }: AppDependencies): Express {
  const app = express();

  app.get('/api/health', async (_request, response) => {
    try {
      await checkDatabase();
      response.json({ status: 'ok' });
    } catch (error) {
      console.error('Health check failed:', error);
      response.status(503).json({ status: 'error', message: 'The database is not reachable.' });
    }
  });

  app.use('/api/webhooks', createWebhookRouter(webhooks));

  return app;
}

import express, { type ErrorRequestHandler, type Express, type Router } from 'express';
import { GitHubError } from './github/client.js';
import { createWebhookRouter, type WebhookDependencies } from './webhooks/route.js';

export interface AppDependencies {
  /** Rejects when the database cannot be reached. */
  checkDatabase: () => Promise<void>;
  webhooks: WebhookDependencies;
  /** Everything that a signed-in user needs. */
  dashboard: Router;
  /** The finished dashboard. Locally, Vite serves it instead. */
  dashboardFolder?: string | undefined;
}

// The dependencies are passed in, so tests can run without a real database.
export function createApp({
  checkDatabase,
  webhooks,
  dashboard,
  dashboardFolder,
}: AppDependencies): Express {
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
  app.use('/api', dashboard);
  if (dashboardFolder) {
    app.use(
      express.static(dashboardFolder, {
        // No other page, for example an app from a PR, may show the dashboard inside itself.
        setHeaders: (response) => {
          response.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
        },
      }),
    );
  }
  app.use((_request, response) => {
    response.status(404).json({ message: 'This address does not exist.' });
  });
  app.use(handleError);

  return app;
}

// Express knows an error handler by its four parameters.
const handleError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  if (error instanceof GitHubError) {
    console.error('A request to GitHub failed:', error.message);
    response.status(502).json({ message: 'GitHub did not answer as expected. Please try again.' });
    return;
  }
  // Express sets a 4xx status on errors caused by the request, such as broken JSON.
  if (error instanceof Error && 'status' in error && Number(error.status) < 500) {
    response.status(Number(error.status)).json({ message: 'The request could not be read.' });
    return;
  }
  console.error('A request failed:', error);
  response.status(500).json({ message: 'The request could not be finished. See the log of the API.' });
};

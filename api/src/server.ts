import pg from 'pg';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createDashboardRouter } from './dashboard/router.js';
import { createGitHubGateway } from './github/gateway.js';
import { handleDelivery } from './webhooks/handle-delivery.js';

const config = loadConfig(process.env);

const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  connectionTimeoutMillis: 5000,
});

// Without this handler, Node.js stops the API when an idle connection breaks,
// for example when PostgreSQL restarts.
pool.on('error', (error) => {
  console.error('Lost an idle database connection:', error.message);
});

const app = createApp({
  checkDatabase: async () => {
    await pool.query('SELECT 1');
  },
  webhooks: {
    secret: config.webhookSecret,
    handleDelivery: (deliveryId, event) => handleDelivery(pool, deliveryId, event),
  },
  dashboard: createDashboardRouter({
    pool,
    github: createGitHubGateway(config.github),
    dashboardUrl: config.dashboardUrl,
  }),
  dashboardFolder: config.dashboardFolder,
});

app.listen(config.port, (error) => {
  if (error) {
    throw error;
  }
  console.log(`API is running on http://localhost:${String(config.port)}`);
});

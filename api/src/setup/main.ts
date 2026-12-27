import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { SmeeClient } from 'smee-client';
import { readDashboardUrl, readDatabaseUrl } from '../config.js';
import { saveSettings } from './env-file.js';
import {
  type AppAddresses,
  type AppKeys,
  listInstalledRepositories,
  readApp,
  readNewApp,
} from './github-app.js';
import { saveProjects } from './projects.js';
import { createSetupApp } from './setup-app.js';

// "aws" creates a second App for the server. The local App and .env stay as they are.
const isAws = process.argv[2] === 'aws';
const SETTINGS_FILE = isAws ? '.env.aws' : '.env';
const ENV_FILE = fileURLToPath(new URL(`../../../${SETTINGS_FILE}`, import.meta.url));
const PORT = 4010;
const SETUP_URL = `http://localhost:${String(PORT)}`;

// The server's database cannot be reached from here. The deployment saves the projects.
const pool = isAws ? null : new pg.Pool({ connectionString: readDatabaseUrl(process.env) });

const app = createSetupApp({
  keys: readKeys(process.env),
  addresses: isAws ? readServerAddresses(process.env) : await readLocalAddresses(process.env),
  settingsFile: SETTINGS_FILE,
  namePrefix: isAws ? 'Spawnr-AWS' : 'Spawnr',
  readNewApp,
  readApp,
  listInstalledRepositories,
  saveNewApp: async (newApp) => {
    await saveSettings(ENV_FILE, {
      GITHUB_APP_ID: newApp.appId,
      GITHUB_APP_PRIVATE_KEY_BASE64: Buffer.from(newApp.privateKey).toString('base64'),
      GITHUB_WEBHOOK_SECRET: newApp.webhookSecret,
      GITHUB_CLIENT_ID: newApp.clientId,
      GITHUB_CLIENT_SECRET: newApp.clientSecret,
    });
    console.log(`The GitHub App exists. Its keys are saved in ${SETTINGS_FILE}.`);
  },
  saveProjects: async (owner, repositories) => {
    if (pool) {
      await saveProjects(pool, owner, repositories);
    }
    console.log(`Chosen projects: ${repositories.map(({ fullName }) => fullName).join(', ')}`);
  },
  onFinished: () => {
    // Waits until the last page is sent, then lets the program end.
    server.close(() => void pool?.end());
    server.closeIdleConnections();
  },
});

// 127.0.0.1 keeps the page closed to other computers on the network.
const server = app.listen(PORT, '127.0.0.1', (error) => {
  if (error) {
    throw error;
  }
  console.log(`Open ${SETUP_URL} and follow the two steps.`);
});

function readKeys(env: NodeJS.ProcessEnv): AppKeys | null {
  const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY_BASE64: key } = env;
  return appId && key ? { appId, privateKey: Buffer.from(key, 'base64').toString('utf8') } : null;
}

async function readLocalAddresses(env: NodeJS.ProcessEnv): Promise<AppAddresses> {
  return {
    webhookUrl: env.SMEE_URL || (await createSmeeChannel()),
    // The API moves the browser on from here to the dashboard's own address.
    callbackUrl: 'http://localhost:5173/api/auth/github/callback',
    setupUrl: SETUP_URL,
  };
}

function readServerAddresses(env: NodeJS.ProcessEnv): AppAddresses {
  const url = readDashboardUrl({ DASHBOARD_URL: env.SPAWNR_BASE_URL });
  return {
    webhookUrl: `${url}/api/webhooks/github`,
    callbackUrl: `${url}/api/auth/github/callback`,
    setupUrl: SETUP_URL,
  };
}

async function createSmeeChannel(): Promise<string> {
  const url = await SmeeClient.createChannel();
  await saveSettings(ENV_FILE, { SMEE_URL: url });
  return url;
}

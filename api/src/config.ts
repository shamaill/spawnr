import type { GitHubSettings } from './github/gateway.js';

export interface Config {
  databaseUrl: string;
  port: number;
  webhookSecret: string;
  github: GitHubSettings;
  /** The dashboard's address without a path, for example http://spawnr.localhost:5173. */
  dashboardUrl: string;
  /** Only set on the server. */
  dashboardFolder: string | undefined;
}

const DEFAULT_PORT = 4000;
const DEFAULT_DASHBOARD_URL = 'http://spawnr.localhost:5173';

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    databaseUrl: readDatabaseUrl(env),
    port: readPort(env),
    webhookSecret: readFromSetup(env, 'GITHUB_WEBHOOK_SECRET'),
    github: readGitHubSettings(env),
    dashboardUrl: readDashboardUrl(env),
    dashboardFolder: env.DASHBOARD_FOLDER || undefined,
  };
}

// The error messages never include the value, because it contains a password.
export function readDatabaseUrl(env: NodeJS.ProcessEnv): string {
  const value = env.DATABASE_URL;
  if (!value) {
    throw new Error('DATABASE_URL is missing. Set it in the .env file.');
  }
  if (!/^postgres(ql)?:\/\//.test(value)) {
    throw new Error('DATABASE_URL must start with postgres:// or postgresql://.');
  }
  return value;
}

export function readPort(env: NodeJS.ProcessEnv): number {
  const value = env.API_PORT;
  if (!value) {
    return DEFAULT_PORT;
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`API_PORT must be a whole number from 1 to 65535, but it is "${value}".`);
  }
  return port;
}

function readGitHubSettings(env: NodeJS.ProcessEnv): GitHubSettings {
  const encodedKey = readFromSetup(env, 'GITHUB_APP_PRIVATE_KEY_BASE64');
  const privateKey = Buffer.from(encodedKey, 'base64').toString('utf8');
  if (!privateKey.includes('PRIVATE KEY')) {
    throw new Error('GITHUB_APP_PRIVATE_KEY_BASE64 is not a base64-encoded private key.');
  }
  return {
    appId: readFromSetup(env, 'GITHUB_APP_ID'),
    privateKey,
    clientId: readFromSetup(env, 'GITHUB_CLIENT_ID'),
    clientSecret: readFromSetup(env, 'GITHUB_CLIENT_SECRET'),
  };
}

export function readDashboardUrl(env: NodeJS.ProcessEnv): string {
  const value = env.DASHBOARD_URL || DEFAULT_DASHBOARD_URL;
  const url = URL.canParse(value) ? new URL(value) : null;
  // The API compares this value with the Origin header, so it must have the same form.
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== value) {
    throw new Error(
      `DASHBOARD_URL must look like ${DEFAULT_DASHBOARD_URL}, without a path, but it is "${value}".`,
    );
  }
  return value;
}

// The message contains only the name, because the values are secret.
function readFromSetup(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) {
    throw new Error(`${name} is missing. Create the GitHub App: npm run github:setup`);
  }
  return value;
}

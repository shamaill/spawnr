export interface Config {
  databaseUrl: string;
  port: number;
  webhookSecret: string;
}

const DEFAULT_PORT = 4000;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    databaseUrl: readDatabaseUrl(env),
    port: readPort(env),
    webhookSecret: readWebhookSecret(env),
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

// Without the secret, the API could not tell GitHub's events from forged ones.
function readWebhookSecret(env: NodeJS.ProcessEnv): string {
  const value = env.GITHUB_WEBHOOK_SECRET;
  if (!value) {
    throw new Error('GITHUB_WEBHOOK_SECRET is missing. Create the GitHub App: npm run github:setup');
  }
  return value;
}

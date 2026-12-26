export interface Config {
  databaseUrl: string;
  port: number;
}

const DEFAULT_PORT = 4000;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    databaseUrl: readDatabaseUrl(env.DATABASE_URL),
    port: readPort(env.API_PORT),
  };
}

// The error messages never include the value, because it contains a password.
function readDatabaseUrl(value: string | undefined): string {
  if (!value) {
    throw new Error('DATABASE_URL is missing. Set it in the .env file.');
  }
  if (!/^postgres(ql)?:\/\//.test(value)) {
    throw new Error('DATABASE_URL must start with postgres:// or postgresql://.');
  }
  return value;
}

function readPort(value: string | undefined): number {
  if (!value) {
    return DEFAULT_PORT;
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`API_PORT must be a whole number from 1 to 65535, but it is "${value}".`);
  }
  return port;
}

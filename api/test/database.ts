import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import pg from 'pg';
import { readDatabaseUrl } from '../src/config.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../db/migrations', import.meta.url));
const ENV_FILE = fileURLToPath(new URL('../../.env', import.meta.url));

export interface TestDatabase {
  url: string;
  migrate: (direction: 'up' | 'down') => Promise<void>;
  drop: () => Promise<void>;
}

/** A separate database, so the tests never touch the local development data. */
export async function createTestDatabase(): Promise<TestDatabase> {
  if (!process.env.DATABASE_URL) {
    process.loadEnvFile(ENV_FILE);
  }
  const databaseUrl = readDatabaseUrl(process.env);
  const name = `spawnr_test_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;

  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)}`);

  const database = {
    url: url.href,
    migrate: async (direction: 'up' | 'down') => {
      await runner({
        databaseUrl: url.href,
        dir: MIGRATIONS_DIR,
        direction,
        count: Infinity,
        migrationsTable: 'pgmigrations',
        log: () => undefined,
      });
    },
    drop: async () => {
      await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)}`);
      await admin.end();
    },
  };
  await database.migrate('up');
  return database;
}

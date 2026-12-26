import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../db/migrations', import.meta.url));
const ENV_FILE = fileURLToPath(new URL('../../.env', import.meta.url));

if (!process.env.DATABASE_URL) {
  process.loadEnvFile(ENV_FILE);
}
const { databaseUrl } = loadConfig(process.env);

// A separate database, so the test never touches the local development data.
const testDatabase = `spawnr_test_${randomUUID().replaceAll('-', '')}`;
const testDatabaseUrl = new URL(databaseUrl);
testDatabaseUrl.pathname = `/${testDatabase}`;

const admin = new pg.Client({ connectionString: databaseUrl });
const db = new pg.Client({ connectionString: testDatabaseUrl.href });

async function migrate(direction: 'up' | 'down'): Promise<void> {
  await runner({
    dbClient: db,
    dir: MIGRATIONS_DIR,
    direction,
    count: Infinity,
    migrationsTable: 'pgmigrations',
    log: () => undefined,
  });
}

async function listTables(): Promise<string[]> {
  const result = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name <> 'pgmigrations'
     ORDER BY table_name`,
  );
  return result.rows.map((row) => row.table_name);
}

async function insertPullRequest(number: number, status = 'building'): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO pull_requests (project_id, number, title, author, after_sha, status)
     SELECT id, $1, 'Fix coupon', 'student', 'abc123', $2 FROM projects
     RETURNING id`,
    [number, status],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error('The test pull request was not saved.');
  }
  return row.id;
}

async function insertJob(pullRequestId: string, status: string): Promise<void> {
  await db.query(`INSERT INTO jobs (pull_request_id, type, status) VALUES ($1, 'create', $2)`, [
    pullRequestId,
    status,
  ]);
}

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(testDatabase)}`);
  await db.connect();
  await migrate('up');
  await db.query(
    `WITH new_user AS (
       INSERT INTO users (github_id, username) VALUES (1, 'student') RETURNING id
     )
     INSERT INTO projects (repo_full_name, installation_id, created_by)
     SELECT 'student/food-delivery-demo', 1, id FROM new_user`,
  );
});

afterAll(async () => {
  await db.end();
  await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(testDatabase)}`);
  await admin.end();
});

describe('first migration', () => {
  it('creates the 7 tables from the spec', async () => {
    expect(await listTables()).toEqual([
      'comparisons',
      'jobs',
      'logs',
      'projects',
      'pull_requests',
      'users',
      'webhook_deliveries',
    ]);
  });

  it('refuses a second running job for the same PR', async () => {
    const pullRequestId = await insertPullRequest(1);
    await insertJob(pullRequestId, 'running');
    await insertJob(pullRequestId, 'queued');

    await expect(insertJob(pullRequestId, 'running')).rejects.toThrow(
      'jobs_one_running_per_pull_request',
    );
  });

  it('allows running jobs for two different PRs', async () => {
    await insertJob(await insertPullRequest(2), 'running');
    await expect(insertJob(await insertPullRequest(3), 'running')).resolves.toBeUndefined();
  });

  it('refuses the same PR number twice in one project', async () => {
    await insertPullRequest(4);
    await expect(insertPullRequest(4)).rejects.toThrow('duplicate key');
  });

  it('refuses statuses that are not in the spec', async () => {
    await expect(insertPullRequest(5, 'approved')).rejects.toThrow('pull_requests_status_check');
    const pullRequestId = await insertPullRequest(6);
    await expect(insertJob(pullRequestId, 'done')).rejects.toThrow('jobs_status_check');
  });

  // Keep this test last, because it removes the tables.
  it('can be undone and applied again', async () => {
    await migrate('down');
    expect(await listTables()).toEqual([]);

    await migrate('up');
    expect(await listTables()).toHaveLength(7);
  });
});

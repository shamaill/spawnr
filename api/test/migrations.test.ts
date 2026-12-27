import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from './database.js';

let database: TestDatabase;
let db: pg.Client;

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
  database = await createTestDatabase();
  db = new pg.Client({ connectionString: database.url });
  await db.connect();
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
  await database.drop();
});

describe('migrations', () => {
  it('creates the 8 tables from the spec', async () => {
    expect(await listTables()).toEqual([
      'comparisons',
      'jobs',
      'logs',
      'projects',
      'pull_requests',
      'sessions',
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
    await database.migrate('down');
    expect(await listTables()).toEqual([]);

    await database.migrate('up');
    expect(await listTables()).toHaveLength(8);
  });
});

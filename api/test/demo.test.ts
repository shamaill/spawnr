import pg from 'pg';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { prepareDemo } from '../src/demo/prepare.js';
import { createTestDatabase, type TestDatabase } from './database.js';

let database: TestDatabase;
let pool: pg.Pool;

beforeAll(async () => {
  database = await createTestDatabase();
  pool = new pg.Pool({ connectionString: database.url });
});

afterAll(async () => {
  await pool.end();
  await database.drop();
});

beforeEach(async () => {
  await pool.query('TRUNCATE users, projects, pull_requests, jobs RESTART IDENTITY CASCADE');
  await pool.query(`INSERT INTO users (github_id, username) VALUES (1, 'student')`);
  await pool.query(
    `INSERT INTO projects (repo_full_name, installation_id, created_by) VALUES ('student/food', 7, 1)`,
  );
});

async function addPullRequest(status: string, isOpen = true): Promise<void> {
  await pool.query(
    `INSERT INTO pull_requests (project_id, number, title, author, after_sha, status, is_open)
     VALUES (1, 1, 'Fix', 'student', 'abc', $1, $2)`,
    [status, isOpen],
  );
}

/** Does the waiting job, as the worker would. */
async function work(error: string | null = null): Promise<void> {
  const result = await pool.query<{ type: string }>(
    `UPDATE jobs SET status = $1, error = $2 WHERE status = 'queued' RETURNING type`,
    [error ? 'failed' : 'succeeded', error],
  );
  const type = result.rows[0]?.type;
  if (type && !error) {
    const status = type === 'delete' ? 'deleted' : 'ready';
    await pool.query('UPDATE pull_requests SET status = $1', [status]);
  }
}

function prepare(isReset: boolean, { answer = true, error = null as string | null } = {}) {
  return prepareDemo(
    {
      pool,
      repository: 'student/food',
      number: 1,
      doCopiesAnswer: () => Promise.resolve(answer),
      pause: vi.fn(() => work(error)),
      say: vi.fn(),
    },
    isReset,
  );
}

async function readJobs(): Promise<string[]> {
  const result = await pool.query<{ type: string }>('SELECT type FROM jobs ORDER BY id');
  return result.rows.map((row) => row.type);
}

it.each([
  { status: 'ready', isReset: false, answer: true, jobs: [] },
  { status: 'ready', isReset: true, answer: true, jobs: ['reset'] },
  { status: 'deleted', isReset: false, answer: true, jobs: ['create'] },
  { status: 'failed', isReset: true, answer: true, jobs: ['create'] },
  { status: 'ready', isReset: false, answer: false, jobs: ['delete', 'create'] },
])('$status, reset $isReset, answers $answer: $jobs', async ({ status, isReset, answer, jobs }) => {
  await addPullRequest(status);
  expect((await prepare(isReset, { answer })).status).toBe('ready');
  expect(await readJobs()).toEqual(jobs);
});

it('waits for a job that is already running', async () => {
  await addPullRequest('ready');
  await pool.query(`INSERT INTO jobs (pull_request_id, type) VALUES (1, 'compare')`);
  await prepare(true);
  expect(await readJobs()).toEqual(['compare', 'reset']);
});

it('says why the reset failed', async () => {
  await addPullRequest('ready');
  await expect(prepare(true, { error: 'GitHub cannot be reached.' })).rejects.toThrow(
    'GitHub cannot be reached.',
  );
});

it('does nothing for a closed or unknown PR', async () => {
  await expect(prepare(false)).rejects.toThrow('does not know PR 1');
  await addPullRequest('deleted', false);
  await expect(prepare(false)).rejects.toThrow('closed on GitHub');
  expect(await readJobs()).toEqual([]);
});

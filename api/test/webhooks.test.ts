import { createHmac, randomUUID } from 'node:crypto';
import { Router } from 'express';
import pg from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { handleDelivery } from '../src/webhooks/handle-delivery.js';
import { createTestDatabase, type TestDatabase } from './database.js';
import {
  buildEvent,
  FIRST_COMMIT,
  pullRequestEvent,
  REPOSITORY,
  SECOND_COMMIT,
} from './github-events.js';

const SECRET = 'only-for-this-test';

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
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await pool.query('TRUNCATE users, webhook_deliveries CASCADE');
  await pool.query(
    `WITH new_user AS (
       INSERT INTO users (github_id, username) VALUES (1, 'student') RETURNING id
     )
     INSERT INTO projects (repo_full_name, installation_id, created_by)
     SELECT $1, 1, id FROM new_user`,
    [REPOSITORY],
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

function sign(body: string, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

interface SendOptions {
  delivery?: string;
  signature?: string | null;
}

function send(name: string, payload: unknown, options: SendOptions = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const app = createApp({
    checkDatabase: () => Promise.resolve(),
    webhooks: {
      secret: SECRET,
      handleDelivery: (id, event) => handleDelivery(pool, id, event),
    },
    dashboard: Router(),
  });
  const call = request(app)
    .post('/api/webhooks/github')
    .set('Content-Type', 'application/json')
    .set('X-GitHub-Event', name)
    .set('X-GitHub-Delivery', options.delivery ?? randomUUID());
  const signature = options.signature === undefined ? sign(body) : options.signature;
  if (signature !== null) {
    void call.set('X-Hub-Signature-256', signature);
  }
  return call.send(body);
}

async function readPullRequests() {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT number, title, author, after_sha, before_sha, status, is_open, error
     FROM pull_requests ORDER BY number`,
  );
  return result.rows;
}

async function readJobs(): Promise<string[]> {
  const result = await pool.query<{ job: string }>(
    `SELECT type || ' ' || status AS job FROM jobs ORDER BY id`,
  );
  return result.rows.map((row) => row.job);
}

async function countDeliveries(): Promise<number> {
  const result = await pool.query('SELECT 1 FROM webhook_deliveries');
  return result.rows.length;
}

describe('signature', () => {
  const event = pullRequestEvent('opened');

  it.each([
    ['is missing', null],
    ['was made with another secret', sign(JSON.stringify(event), 'another-secret')],
    ['belongs to another body', sign('{}')],
    ['has the wrong length', 'sha256=abc'],
  ])('refuses an event when the signature %s', async (_case, signature) => {
    const response = await send('pull_request', event, { signature });

    expect(response.status).toBe(401);
    expect(await readPullRequests()).toEqual([]);
    expect(await countDeliveries()).toBe(0);
  });

  // The example from GitHub's documentation.
  it('calculates the same signature as GitHub', async () => {
    const { isSignedByGitHub } = await import('../src/webhooks/signature.js');
    expect(
      isSignedByGitHub(
        Buffer.from('Hello, World!'),
        'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
        "It's a Secret to Everybody",
      ),
    ).toBe(true);
  });

  it('refuses a request without a body', async () => {
    const app = createApp({
      checkDatabase: () => Promise.resolve(),
      webhooks: { secret: SECRET, handleDelivery: () => Promise.reject(new Error('not used')) },
      dashboard: Router(),
    });
    expect((await request(app).post('/api/webhooks/github')).status).toBe(401);
  });
});

describe('invalid events', () => {
  it.each([
    ['is not JSON', '{'],
    ['has no commit', pullRequestEvent('opened', { commit: 'main' })],
    ['has no PR', { action: 'opened' }],
  ])('refuses a signed event that %s', async (_case, payload) => {
    expect((await send('pull_request', payload)).status).toBe(400);
    expect(await readPullRequests()).toEqual([]);
  });

  it('ignores events and actions that Spawnr does not use', async () => {
    expect((await send('ping', { zen: 'Design for failure.' })).status).toBe(200);
    expect((await send('pull_request', pullRequestEvent('labeled'))).status).toBe(200);
    expect(await readPullRequests()).toEqual([]);
  });
});

describe('pull requests', () => {
  it('saves an opened PR as building, without a job', async () => {
    const response = await send(
      'pull_request',
      pullRequestEvent('opened', { title: 'Köfte – 10 % off 🍔' }),
    );

    expect(response.status).toBe(200);
    expect(await readPullRequests()).toEqual([
      {
        number: 1,
        title: 'Köfte – 10 % off 🍔',
        author: 'student',
        after_sha: FIRST_COMMIT,
        before_sha: null,
        status: 'building',
        is_open: true,
        error: null,
      },
    ]);
    expect(await readJobs()).toEqual([]);
  });

  it.each([
    ['another repository', { id: 99, full_name: 'stranger/food-delivery-demo' }],
    ['a deleted repository', null],
  ])('ignores a PR from %s', async (_case, headRepository) => {
    const response = await send('pull_request', pullRequestEvent('opened', { headRepository }));

    expect(response.body).toEqual({ message: 'Ignored: The PR comes from a fork.' });
    expect(await readPullRequests()).toEqual([]);
  });

  it('ignores a repository that is not a project', async () => {
    await pool.query('DELETE FROM projects');
    const response = await send('pull_request', pullRequestEvent('opened'));

    expect(response.status).toBe(200);
    expect(await readPullRequests()).toEqual([]);
  });

  it('remembers the newest installation ID', async () => {
    await send('pull_request', pullRequestEvent('opened'));
    const result = await pool.query('SELECT installation_id FROM projects');
    expect(result.rows).toEqual([{ installation_id: '77' }]);
  });

  it('handles the same delivery only once', async () => {
    await send('pull_request', pullRequestEvent('opened'));
    await send('pull_request', pullRequestEvent('closed'), { delivery: 'same' });
    const repeat = await send('pull_request', pullRequestEvent('closed'), { delivery: 'same' });

    expect(repeat.body).toEqual({ message: 'Ignored: this event was already received.' });
    expect(await readJobs()).toEqual(['delete queued']);
  });

  it('accepts a delivery again when it could not be saved the first time', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await pool.query('ALTER TABLE pull_requests RENAME TO hidden');
    const first = await send('pull_request', pullRequestEvent('opened'), { delivery: 'again' });
    await pool.query('ALTER TABLE hidden RENAME TO pull_requests');
    const second = await send('pull_request', pullRequestEvent('opened'), { delivery: 'again' });

    expect([first.status, second.status]).toEqual([500, 200]);
    expect(await readPullRequests()).toHaveLength(1);
  });

  it('adds a delete job and cancels waiting jobs when a PR closes', async () => {
    await send('pull_request', pullRequestEvent('opened'));
    await send('workflow_run', buildEvent('success'));
    await send('pull_request', pullRequestEvent('closed'));

    expect(await readJobs()).toEqual(['create cancelled', 'delete queued']);
    expect(await readPullRequests()).toMatchObject([{ is_open: false }]);
  });

  it('builds a reopened PR again and cancels its waiting delete job', async () => {
    await send('pull_request', pullRequestEvent('opened'));
    await send('pull_request', pullRequestEvent('closed'));
    await send('pull_request', pullRequestEvent('reopened'));

    expect(await readJobs()).toEqual(['delete cancelled']);
    expect(await readPullRequests()).toMatchObject([{ is_open: true, status: 'building' }]);
  });
});

describe('builds', () => {
  beforeEach(async () => {
    await send('pull_request', pullRequestEvent('opened'));
  });

  it('adds a create job after the first build', async () => {
    await send('workflow_run', buildEvent('success'));

    expect(await readJobs()).toEqual(['create queued']);
    expect(await readPullRequests()).toMatchObject([{ status: 'waiting' }]);
  });

  it('adds an update_after job while the Before copy runs', async () => {
    await pool.query(`UPDATE pull_requests SET before_url = 'http://before.localhost'`);
    await send('pull_request', pullRequestEvent('synchronize', { commit: SECOND_COMMIT }));
    await send('workflow_run', buildEvent('success', { commit: SECOND_COMMIT }));

    expect(await readJobs()).toEqual(['update_after queued']);
  });

  it('ignores the build of an older commit', async () => {
    await send('workflow_run', buildEvent('success'));
    await send('pull_request', pullRequestEvent('synchronize', { commit: SECOND_COMMIT }));
    await send('workflow_run', buildEvent('success'));

    expect(await readJobs()).toEqual(['create cancelled']);
    expect(await readPullRequests()).toMatchObject([
      { status: 'building', after_sha: SECOND_COMMIT },
    ]);
  });

  it('sets a failed build to failed, with a link', async () => {
    await send('workflow_run', buildEvent('failure'));

    const [pullRequest] = await readPullRequests();
    expect(pullRequest?.status).toBe('failed');
    expect(pullRequest?.error).toContain('/actions/runs/5');
    expect(await readJobs()).toEqual([]);
  });

  it.each([
    ['another workflow', { path: '.github/workflows/tests.yml' }],
    ['a push to main', { event: 'push' }],
  ])('ignores %s', async (_case, run) => {
    await send('workflow_run', buildEvent('success', { run }));
    expect(await readJobs()).toEqual([]);
  });

  it('ignores a build that ends after the PR was closed', async () => {
    await send('pull_request', pullRequestEvent('closed'));
    await send('workflow_run', buildEvent('success'));
    expect(await readJobs()).toEqual(['delete queued']);
  });
});

import pg from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createDashboardRouter } from '../src/dashboard/router.js';
import { GitHubError } from '../src/github/client.js';
import type { GitHubGateway } from '../src/github/gateway.js';
import { createTestDatabase, type TestDatabase } from './database.js';

const DASHBOARD = 'http://spawnr.localhost:5173';
const OWNER = { githubId: '1', username: 'student', avatarUrl: 'https://example.com/a.png' };
const STRANGER = { githubId: '2', username: 'stranger', avatarUrl: 'https://example.com/b.png' };

let database: TestDatabase;
let pool: pg.Pool;
let github: ReturnType<typeof createFakeGitHub>;
let browser: ReturnType<typeof request.agent>;
let pullRequestId: string;

function createFakeGitHub() {
  return {
    signInUrl: vi.fn((state: string) => `https://github.com/login?state=${state}`),
    readUser: vi.fn(() => Promise.resolve(OWNER)),
    canWrite: vi.fn<GitHubGateway['canWrite']>((_repository, _installation, user) =>
      Promise.resolve(user.githubId === OWNER.githubId),
    ),
    findRepository: vi.fn<GitHubGateway['findRepository']>(() =>
      Promise.resolve({ fullName: 'student/Food', installationId: '7', hasSpawnrFile: true }),
    ),
    installUrl: vi.fn(() => Promise.resolve('https://github.com/apps/spawnr/installations/new')),
  } satisfies GitHubGateway;
}

function newBrowser() {
  const app = createApp({
    checkDatabase: () => Promise.resolve(),
    webhooks: { secret: 'test', handleDelivery: () => Promise.resolve('') },
    dashboard: createDashboardRouter({ pool, github, dashboardUrl: DASHBOARD }),
  });
  return request.agent(app);
}

async function startLogin(): Promise<string> {
  const response = await browser.get('/api/auth/github').expect(302);
  return new URL(response.headers.location ?? '').searchParams.get('state') ?? '';
}

async function signIn(): Promise<void> {
  const state = await startLogin();
  await browser
    .get('/api/auth/github/callback')
    .query({ code: 'abc', state })
    .expect(302)
    .expect('Location', `${DASHBOARD}/`);
}

const post = (path: string) => browser.post(path).set('Origin', DASHBOARD);

async function setStatus(status: string, isOpen = true): Promise<void> {
  await pool.query('UPDATE pull_requests SET status = $1, is_open = $2', [status, isOpen]);
}

async function readJobs(): Promise<string[]> {
  const result = await pool.query<{ job: string }>(
    `SELECT type || ' ' || status AS job FROM jobs ORDER BY id`,
  );
  return result.rows.map((row) => row.job);
}

beforeAll(async () => {
  database = await createTestDatabase();
  pool = new pg.Pool({ connectionString: database.url });
});

afterAll(async () => {
  await pool.end();
  await database.drop();
});

beforeEach(async () => {
  await pool.query('TRUNCATE users CASCADE');
  const result = await pool.query<{ id: string }>(
    `WITH owner AS (
       INSERT INTO users (github_id, username) VALUES (1, 'old-name') RETURNING id
     ), project AS (
       INSERT INTO projects (repo_full_name, installation_id, created_by)
       SELECT 'student/food', 7, id FROM owner RETURNING id
     )
     INSERT INTO pull_requests (project_id, number, title, author, before_sha, after_sha, status)
     SELECT id, 1, 'Fix the coupon', 'student', 'aaa', 'bbb', 'ready' FROM project RETURNING id`,
  );
  pullRequestId = result.rows[0]?.id ?? '';
  github = createFakeGitHub();
  browser = newBrowser();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('login', () => {
  it('signs in, shows the user and signs out', async () => {
    await signIn();
    await browser
      .get('/api/me')
      .expect(200, { username: 'student', avatarUrl: 'https://example.com/a.png' });

    await post('/api/auth/logout').expect(204);
    await browser.get('/api/me').expect(401);
    expect((await pool.query('SELECT 1 FROM sessions')).rows).toEqual([]);
  });

  it('stores only a hash of the token and hides the cookie from scripts', async () => {
    const state = await startLogin();
    const response = await browser.get('/api/auth/github/callback').query({ code: 'abc', state });

    const cookie = String(response.headers['set-cookie']);
    expect(cookie).toMatch(/spawnr_session=[^;]+;.*HttpOnly; SameSite=Lax/);
    const token = /spawnr_session=([^;]+)/.exec(cookie)?.[1] ?? '';
    const saved = await pool.query<{ token_hash: string }>('SELECT token_hash FROM sessions');
    expect(saved.rows[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.rows[0]?.token_hash).not.toBe(token);
  });

  it.each([
    ['another state', { code: 'abc', state: 'wrong' }],
    ['no code, because the user chose Cancel', { error: 'access_denied' }],
  ])('refuses an answer with %s', async (_case, query) => {
    await startLogin();
    await browser
      .get('/api/auth/github/callback')
      .query(query)
      .expect('Location', `${DASHBOARD}/#/login-failed`);
    expect(github.readUser).not.toHaveBeenCalled();
  });

  it('moves from localhost to the address that has the cookie, but only once', async () => {
    const first = await browser.get('/api/auth/github/callback?code=abc&state=x').expect(302);
    expect(first.headers.location).toBe(
      `${DASHBOARD}/api/auth/github/callback?code=abc&state=x&moved=1`,
    );
    await browser
      .get('/api/auth/github/callback?code=abc&state=x&moved=1')
      .expect('Location', `${DASHBOARD}/#/login-failed`);
  });

  it('explains nothing secret when GitHub refuses the code', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    github.readUser.mockRejectedValue(new GitHubError('refused'));
    const state = await startLogin();
    await browser
      .get('/api/auth/github/callback')
      .query({ code: 'abc', state })
      .expect('Location', `${DASHBOARD}/#/login-failed`);
  });

  it('does not accept an expired session', async () => {
    await signIn();
    await pool.query(`UPDATE sessions SET expires_at = now() - interval '1 second'`);
    await browser.get('/api/me').expect(401);
  });
});

describe('access', () => {
  it.each(['/api/me', '/api/projects', '/api/projects/1/prs', '/api/prs/1', '/api/prs/1/logs'])(
    'refuses %s without a login',
    async (path) => {
      await browser.get(path).expect(401);
    },
  );

  it('hides everything from a user without write access', async () => {
    github.readUser.mockResolvedValue(STRANGER);
    await signIn();

    await browser.get('/api/projects').expect(200, []);
    const project = await pool.query<{ id: string }>('SELECT id FROM projects');
    await browser.get(`/api/projects/${project.rows[0]?.id ?? ''}/prs`).expect(404);
    for (const path of ['', '/changes', '/logs']) {
      await browser.get(`/api/prs/${pullRequestId}${path}`).expect(404);
    }
    for (const path of ['compare', 'reset', 'restart', 'used']) {
      await post(`/api/prs/${pullRequestId}/${path}`).expect(404);
    }
    await browser.delete(`/api/prs/${pullRequestId}/copies`).set('Origin', DASHBOARD).expect(404);
    expect(await readJobs()).toEqual([]);
  });

  it.each([undefined, 'http://spawnr-1-pr-1-after.spawnr.localhost:8090', 'null'])(
    'refuses a change that comes from %s',
    async (origin) => {
      await signIn();
      const call = browser.post(`/api/prs/${pullRequestId}/reset`);
      await (origin ? call.set('Origin', origin) : call).expect(403);
      expect(await readJobs()).toEqual([]);
    },
  );

  it('answers 502 when GitHub cannot be asked', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await signIn();
    github.canWrite.mockRejectedValue(new GitHubError('no internet'));
    await browser.get(`/api/prs/${pullRequestId}`).expect(502);
  });

  it.each(['0', 'abc', '99999999999999999999', '1%3B'])('answers 404 for the PR ID %s', async (id) => {
    await signIn();
    await browser.get(`/api/prs/${id}`).expect(404);
  });
});

describe('projects', () => {
  beforeEach(signIn);

  it('lists projects and their PRs', async () => {
    const projects = await browser.get('/api/projects').expect(200);
    const [project] = projects.body as { id: string; repository: string }[];
    expect(project?.repository).toBe('student/food');

    const list = await browser.get(`/api/projects/${project?.id ?? ''}/prs`).expect(200);
    expect(list.body).toMatchObject({
      repository: 'student/food',
      pullRequests: [
        { id: pullRequestId, number: 1, title: 'Fix the coupon', author: 'student', status: 'ready' },
      ],
    });
  });

  it('adds a project with the spelling from GitHub', async () => {
    const added = await post('/api/projects').send({ repository: ' student/other ' }).expect(201);
    expect(added.body).toMatchObject({ repository: 'student/Food' });
    expect(github.findRepository).toHaveBeenCalledWith('student/other');
  });

  it.each(['food', 'a/..', 'a/b?x=1', '../x', '', 5])('refuses the name %j', async (repository) => {
    await post('/api/projects').send({ repository }).expect(400);
    expect(github.findRepository).not.toHaveBeenCalled();
  });

  it('explains how to install the App', async () => {
    github.findRepository.mockResolvedValue(null);
    const response = await post('/api/projects').send({ repository: 'student/new' }).expect(404);
    expect(JSON.stringify(response.body)).toContain('/apps/spawnr/installations/new');
  });

  it('refuses a repository without write access or without a spawnr.yml', async () => {
    const found = { fullName: 'other/app', installationId: '7', hasSpawnrFile: false };
    github.findRepository.mockResolvedValue(found);
    await post('/api/projects').send({ repository: 'other/app' }).expect(400);
    github.canWrite.mockResolvedValue(false);
    await post('/api/projects').send({ repository: 'other/app' }).expect(404);
    expect((await pool.query('SELECT 1 FROM projects')).rows).toHaveLength(1);
  });
});

describe('one PR', () => {
  beforeEach(signIn);
  const send = (path: string) => post(`/api/prs/${pullRequestId}/${path}`);

  it('shows the PR, its newest job, comparison and logs', async () => {
    await pool.query(
      `INSERT INTO jobs (pull_request_id, type, status, error) VALUES
         ($1, 'compare', 'failed', 'no database'), ($1, 'reset', 'cancelled', NULL)`,
      [pullRequestId],
    );
    await pool.query(
      `INSERT INTO comparisons (pull_request_id, result, created_at) VALUES
         ($1, '{"old": true}', now() - interval '1 hour'), ($1, '{"new": true}', now())`,
      [pullRequestId],
    );
    await pool.query(
      `INSERT INTO logs (pull_request_id, copy, service, text) VALUES ($1, 'after', 'backend', 'log')`,
      [pullRequestId],
    );

    const details = await browser.get(`/api/prs/${pullRequestId}`).expect(200);
    expect(details.body).toMatchObject({
      repository: 'student/food',
      beforeSha: 'aaa',
      job: { type: 'compare', status: 'failed', error: 'no database' },
    });
    expect(details.body).not.toHaveProperty('installationId');
    const changes = await browser.get(`/api/prs/${pullRequestId}/changes`).expect(200);
    expect(changes.body).toMatchObject({ comparison: { result: { new: true } } });
    const logs = await browser.get(`/api/prs/${pullRequestId}/logs`).expect(200);
    expect(logs.body).toMatchObject([{ copy: 'after', service: 'backend', text: 'log' }]);
  });

  it('has no comparison at first', async () => {
    await browser.get(`/api/prs/${pullRequestId}/changes`).expect(200, { comparison: null });
  });

  it('adds one compare job, even after two clicks at once', async () => {
    await Promise.all([send('compare').expect(202), send('compare').expect(202)]);
    expect(await readJobs()).toEqual(['compare queued']);
  });

  it('lets a reset replace a waiting comparison, but not the other way round', async () => {
    await send('compare').expect(202);
    await send('reset').expect(202);
    await send('compare').expect(409);
    expect(await readJobs()).toEqual(['compare cancelled', 'reset queued']);
  });

  it.each(['waiting', 'building', 'starting', 'failed', 'deleted'])(
    'compares and resets nothing while the PR is %s',
    async (status) => {
      await setStatus(status);
      await send('compare').expect(409);
      await send('reset').expect(409);
      expect(await readJobs()).toEqual([]);
    },
  );

  it('starts deleted copies again, but only while the PR is open', async () => {
    await setStatus('deleted', false);
    await send('restart').expect(409);
    await setStatus('deleted');
    await send('restart').expect(202);

    expect(await readJobs()).toEqual(['create queued']);
    const details = await browser.get(`/api/prs/${pullRequestId}`);
    expect(details.body).toMatchObject({ status: 'waiting', error: null });
  });

  it('deletes the copies', async () => {
    await browser.delete(`/api/prs/${pullRequestId}/copies`).set('Origin', DASHBOARD).expect(202);
    expect(await readJobs()).toEqual(['delete queued']);
  });

  it('saves when the page was used, without changing the time of the last update', async () => {
    const read = async () =>
      (await pool.query<{ updated_at: Date; last_used_at: Date | null }>('SELECT * FROM pull_requests'))
        .rows[0];
    const before = await read();
    await send('used').expect(204);
    const after = await read();
    expect(before?.last_used_at).toBeNull();
    expect(after?.last_used_at).toBeInstanceOf(Date);
    expect(after?.updated_at).toEqual(before?.updated_at);
  });
});

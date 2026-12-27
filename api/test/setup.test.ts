import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveSettings } from '../src/setup/env-file.js';
import { createSetupApp, type SetupDependencies } from '../src/setup/setup-app.js';

const NEW_APP = {
  appId: '12',
  privateKey: 'private-key-text',
  webhookSecret: 'webhook-secret-text',
  clientId: 'client-id-text',
  clientSecret: 'client-secret-text',
};
const OWNER = { githubId: 1, username: 'student', avatarUrl: 'https://example.com/a.png' };
const DEMO = { fullName: 'student/food', installationId: 5, hasSpawnrFile: true };

function createDependencies() {
  return {
    keys: null,
    addresses: {
      webhookUrl: 'https://smee.io/test',
      callbackUrl: 'http://localhost:5173/api/auth/github/callback',
      setupUrl: 'http://localhost:4010',
    },
    settingsFile: '.env',
    namePrefix: 'Spawnr',
    readNewApp: vi.fn(() => Promise.resolve(NEW_APP)),
    readApp: vi.fn(() => Promise.resolve({ slug: 'spawnr-test', owner: OWNER })),
    listInstalledRepositories: vi.fn(() => Promise.resolve([DEMO])),
    saveNewApp: vi.fn(() => Promise.resolve()),
    saveProjects: vi.fn(() => Promise.resolve()),
    onFinished: vi.fn(),
  } satisfies SetupDependencies;
}

function readState(html: string): string {
  return /state=([0-9a-f]+)/.exec(html)?.[1] ?? '';
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('setup page', () => {
  it('asks GitHub for exactly the permissions and events of the spec', async () => {
    const page = await request(createSetupApp(createDependencies())).get('/');

    const field = /name="manifest" value="([^"]+)"/.exec(page.text)?.[1] ?? '';
    const manifest: unknown = JSON.parse(field.replaceAll('&quot;', '"'));
    expect(manifest).toMatchObject({
      public: false,
      hook_attributes: { url: 'https://smee.io/test' },
      callback_urls: ['http://localhost:5173/api/auth/github/callback'],
      redirect_url: 'http://localhost:4010/created',
      default_events: ['pull_request', 'workflow_run'],
      default_permissions: {
        pull_requests: 'write',
        contents: 'read',
        actions: 'read',
        metadata: 'read',
      },
    });
  });

  it('saves the keys once, never shows them, and saves the projects', async () => {
    const dependencies = createDependencies();
    const app = createSetupApp(dependencies);
    const state = readState((await request(app).get('/')).text);

    const created = await request(app).get('/created').query({ code: 'abc', state });
    await request(app).get('/created').query({ code: 'abc', state });
    const install = await request(app).get('/');
    const installed = await request(app).get('/installed');

    expect(created.status).toBe(302);
    expect(dependencies.saveNewApp).toHaveBeenCalledExactlyOnceWith(NEW_APP);
    expect(install.text).toContain('https://github.com/apps/spawnr-test/installations/new');
    expect(dependencies.saveProjects).toHaveBeenCalledWith(OWNER, [DEMO]);
    expect(dependencies.onFinished).toHaveBeenCalledOnce();
    for (const page of [created, install, installed]) {
      expect(page.text).not.toMatch(/(key|secret)-text/);
    }
  });

  it('refuses an answer that does not belong to this page', async () => {
    const dependencies = createDependencies();
    const response = await request(createSetupApp(dependencies))
      .get('/created')
      .query({ code: 'abc', state: 'wrong' });

    expect(response.status).toBe(400);
    expect(dependencies.readNewApp).not.toHaveBeenCalled();
  });

  it('does not save repositories without a spawnr.yml', async () => {
    const dependencies = createDependencies();
    dependencies.listInstalledRepositories.mockResolvedValue([{ ...DEMO, hasSpawnrFile: false }]);
    const app = createSetupApp({ ...dependencies, keys: NEW_APP });

    const response = await request(app).get('/installed');

    expect(response.text).toContain('has a spawnr.yml');
    expect(dependencies.saveProjects).not.toHaveBeenCalled();
    expect(dependencies.onFinished).not.toHaveBeenCalled();
  });
});

describe('saveSettings', () => {
  let folder: string;
  let file: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'spawnr-'));
    file = join(folder, '.env');
  });

  afterEach(async () => {
    await rm(folder, { recursive: true });
  });

  it('replaces and adds values, keeps other lines and closes the file to others', async () => {
    await writeFile(file, '# Note\nAPI_PORT=4000\nAPP_ID=\nLAST=1');

    await saveSettings(file, { APP_ID: '12', NEW: 'a+/=' });

    expect(await readFile(file, 'utf8')).toBe('# Note\nAPI_PORT=4000\nAPP_ID=12\nLAST=1\nNEW=a+/=\n');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('refuses a value that could break the file, without showing it', async () => {
    await writeFile(file, 'A=1\n');
    const save = saveSettings(file, { A: 'hidden\nB=2' });

    await expect(save).rejects.toThrow('The value of A');
    await expect(save).rejects.not.toThrow('hidden');
    expect(await readFile(file, 'utf8')).toBe('A=1\n');
  });
});

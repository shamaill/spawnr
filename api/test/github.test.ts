import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberAccess } from '../src/github/access.js';
import { GitHubError } from '../src/github/client.js';
import { createGitHubGateway } from '../src/github/gateway.js';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const SETTINGS = { appId: '12', privateKey, clientId: 'client', clientSecret: 'client-secret' };
const USER = { githubId: '5', username: 'student', avatarUrl: 'https://example.com/a.png' };
const API = 'https://api.github.com';
const PERMISSION = `GET ${API}/repos/student/food/collaborators/student/permission`;

const fetchMock = vi.fn<(url: string, options: RequestInit) => Promise<Response>>();

function answerWith(answers: Record<string, [status: number, body: unknown]>): void {
  const all: typeof answers = {
    [`POST ${API}/app/installations/7/access_tokens`]: [201, { token: 'short-lived' }],
    ...answers,
  };
  fetchMock.mockImplementation((url, options) => {
    const [status, body] = all[`${options.method ?? 'GET'} ${url}`] ?? [404, {}];
    return Promise.resolve(Response.json(body, { status }));
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('write access', () => {
  const canWrite = () => createGitHubGateway(SETTINGS).canWrite('student/food', '7', USER);

  it.each([
    ['admin', true],
    ['write', true],
    ['read', false],
    ['none', false],
  ])('for the permission "%s" is %s', async (permission, expected) => {
    answerWith({ [PERMISSION]: [200, { permission, user: { id: 5 } }] });
    expect(await canWrite()).toBe(expected);
  });

  it('is refused when somebody else took over the username', async () => {
    answerWith({ [PERMISSION]: [200, { permission: 'admin', user: { id: 6 } }] });
    expect(await canWrite()).toBe(false);
  });

  it('is refused when GitHub does not know the user', async () => {
    answerWith({});
    expect(await canWrite()).toBe(false);
  });

  it('is an error when GitHub has a problem', async () => {
    answerWith({ [PERMISSION]: [500, {}] });
    await expect(canWrite()).rejects.toThrow('GitHub refused a request: 500');
  });
});

describe('remembered access', () => {
  it('asks once a minute and survives a short network problem', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let time = 0;
    const ask = vi.fn(() => Promise.resolve(true));
    const canWrite = rememberAccess(ask, () => time);
    const check = () => canWrite('student/food', '7', USER);

    await check();
    time = 59_000;
    await check();
    expect(ask).toHaveBeenCalledTimes(1);

    ask.mockRejectedValue(new GitHubError('no internet'));
    time = 30 * 60_000;
    expect(await check()).toBe(true);
    time = 61 * 60_000;
    await expect(check()).rejects.toThrow('no internet');
  });

  it('forgets access that GitHub takes away', async () => {
    let time = 0;
    const ask = vi.fn(() => Promise.resolve(true));
    const canWrite = rememberAccess(ask, () => time);
    await canWrite('student/food', '7', USER);
    ask.mockResolvedValue(false);
    time = 61_000;
    expect(await canWrite('student/food', '7', USER)).toBe(false);
  });
});

describe('login', () => {
  const TOKEN = 'POST https://github.com/login/oauth/access_token';

  it('exchanges the code for the user', async () => {
    answerWith({
      [TOKEN]: [200, { access_token: 'user-token' }],
      [`GET ${API}/user`]: [200, { id: 5, login: 'student', avatar_url: USER.avatarUrl }],
    });
    expect(await createGitHubGateway(SETTINGS).readUser('abc')).toEqual(USER);
  });

  it('refuses a wrong code, without showing the secret', async () => {
    answerWith({ [TOKEN]: [200, { error: 'bad_verification_code' }] });
    const login = createGitHubGateway(SETTINGS).readUser('abc');
    await expect(login).rejects.toThrow('did not accept the login code');
    await expect(login).rejects.not.toThrow('client-secret');
  });
});

it('finds a repository only where the App is installed', async () => {
  const github = createGitHubGateway(SETTINGS);
  answerWith({});
  expect(await github.findRepository('student/food')).toBeNull();

  answerWith({
    [`GET ${API}/repos/student/food/installation`]: [200, { id: 7 }],
    [`GET ${API}/repos/student/food`]: [200, { full_name: 'Student/Food' }],
  });
  expect(await github.findRepository('student/food')).toEqual({
    fullName: 'Student/Food',
    installationId: '7',
    hasSpawnrFile: false,
  });
});

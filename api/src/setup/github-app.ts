import { createSign } from 'node:crypto';
import { readId, readText, readValue } from '../webhooks/payload.js';

const GITHUB_API = 'https://api.github.com';

export interface AppKeys {
  appId: string;
  privateKey: string;
}

export interface NewApp extends AppKeys {
  webhookSecret: string;
  clientId: string;
  clientSecret: string;
}

export interface Owner {
  githubId: number;
  username: string;
  avatarUrl: string;
}

export interface InstalledRepository {
  fullName: string;
  installationId: number;
  /** Spawnr can only run a repository that has a spawnr.yml. */
  hasSpawnrFile: boolean;
}

/** The settings of the GitHub App, from section 6 of the spec. */
export function buildManifest(name: string, smeeUrl: string, setupUrl: string): object {
  return {
    name,
    url: 'https://github.com/shamaill/spawnr',
    description: 'Shows a pull request before and after, side by side.',
    hook_attributes: { url: smeeUrl, active: true },
    redirect_url: `${setupUrl}/created`,
    setup_url: `${setupUrl}/installed`,
    setup_on_update: true,
    // For the login in milestone 4. The dashboard passes /api on to the API.
    callback_urls: ['http://localhost:5173/api/auth/github/callback'],
    public: false,
    default_permissions: {
      pull_requests: 'write',
      contents: 'read',
      actions: 'read',
      metadata: 'read',
    },
    default_events: ['pull_request', 'workflow_run'],
  };
}

/** Exchanges the code that GitHub sends after the click for the keys of the new App. */
export async function readNewApp(code: string): Promise<NewApp> {
  const app = await request('POST', `/app-manifests/${encodeURIComponent(code)}/conversions`);
  return {
    appId: String(readId(app, 'id')),
    privateKey: readText(app, 'pem'),
    webhookSecret: readText(app, 'webhook_secret'),
    clientId: readText(app, 'client_id'),
    clientSecret: readText(app, 'client_secret'),
  };
}

export async function readApp(keys: AppKeys): Promise<{ slug: string; owner: Owner }> {
  const app = await request('GET', '/app', createAppToken(keys));
  return {
    slug: readText(app, 'slug'),
    owner: {
      githubId: readId(app, 'owner.id'),
      username: readText(app, 'owner.login'),
      avatarUrl: readText(app, 'owner.avatar_url'),
    },
  };
}

export async function listInstalledRepositories(keys: AppKeys): Promise<InstalledRepository[]> {
  const installations = await request('GET', '/app/installations', createAppToken(keys));
  const repositories = [];
  for (const installation of readList(installations)) {
    const installationId = readId(installation, 'id');
    const access = await request(
      'POST',
      `/app/installations/${String(installationId)}/access_tokens`,
      createAppToken(keys),
    );
    const token = readText(access, 'token');
    for (const fullName of await listNames(token)) {
      const file = await send('GET', `/repos/${fullName}/contents/spawnr.yml`, token);
      repositories.push({ fullName, installationId, hasSpawnrFile: file.ok });
    }
  }
  return repositories;
}

async function listNames(token: string): Promise<string[]> {
  const names: string[] = [];
  for (let page = 1; ; page += 1) {
    const path = `/installation/repositories?per_page=100&page=${String(page)}`;
    const answer = await request('GET', path, token);
    const repositories = readList(readValue(answer, 'repositories'));
    names.push(...repositories.map((repository) => readText(repository, 'full_name')));
    if (repositories.length < 100) {
      return names;
    }
  }
}

/** A short proof, signed with the private key, that a request comes from the App. */
function createAppToken({ appId, privateKey }: AppKeys): string {
  const now = Math.floor(Date.now() / 1000);
  // One minute earlier, because the clocks of two computers are never equal.
  const claims = { iat: now - 60, exp: now + 540, iss: appId };
  const content = [{ alg: 'RS256', typ: 'JWT' }, claims]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.');
  const signature = createSign('RSA-SHA256').update(content).sign(privateKey, 'base64url');
  return `${content}.${signature}`;
}

function readList(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error('GitHub sent an answer that is not a list.');
  }
  return value;
}

async function request(method: string, path: string, token?: string): Promise<unknown> {
  const response = await send(method, path, token);
  if (!response.ok) {
    // Without the path, because it can contain the temporary code.
    throw new Error(`GitHub refused a request during the setup: ${String(response.status)}.`);
  }
  return response.json();
}

function send(method: string, path: string, token?: string): Promise<Response> {
  return fetch(`${GITHUB_API}${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(20_000),
  });
}

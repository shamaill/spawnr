import { readId, readText } from '../webhooks/payload.js';
import { type AppKeys, createAppToken, GitHubError, request, send } from './client.js';

export interface GitHubUser {
  githubId: string;
  username: string;
  avatarUrl: string;
}

export interface FoundRepository {
  fullName: string;
  installationId: string;
  /** Spawnr can only run a repository that has a spawnr.yml. */
  hasSpawnrFile: boolean;
}

/** Everything the dashboard's API asks GitHub. Tests use a fake one. */
export interface GitHubGateway {
  signInUrl: (state: string) => string;
  /** Exchanges the code from the login for the user. The user's token is not kept. */
  readUser: (code: string) => Promise<GitHubUser>;
  canWrite: (repository: string, installationId: string, user: GitHubUser) => Promise<boolean>;
  /** Returns null when the GitHub App is not installed on the repository. */
  findRepository: (fullName: string) => Promise<FoundRepository | null>;
  installUrl: () => Promise<string>;
}

export interface GitHubSettings extends AppKeys {
  clientId: string;
  clientSecret: string;
}

// GitHub's tokens work for one hour. They are replaced a little earlier.
const TOKEN_LIFETIME = 50 * 60 * 1000;

export function createGitHubGateway(settings: GitHubSettings): GitHubGateway {
  const tokens = new Map<string, { value: string; expires: number }>();

  async function tokenFor(installationId: string): Promise<string> {
    const known = tokens.get(installationId);
    if (known && known.expires > Date.now()) {
      return known.value;
    }
    const answer = await request(
      'POST',
      `/app/installations/${installationId}/access_tokens`,
      createAppToken(settings),
    );
    const value = readText(answer, 'token');
    tokens.set(installationId, { value, expires: Date.now() + TOKEN_LIFETIME });
    return value;
  }

  return {
    signInUrl: (state) => {
      const query = new URLSearchParams({ client_id: settings.clientId, state });
      return `https://github.com/login/oauth/authorize?${query.toString()}`;
    },

    readUser: async (code) => {
      const user = await request('GET', '/user', await exchangeCode(settings, code));
      return {
        githubId: String(readId(user, 'id')),
        username: readText(user, 'login'),
        avatarUrl: readText(user, 'avatar_url'),
      };
    },

    canWrite: async (repository, installationId, user) => {
      const path = `/repos/${repository}/collaborators/${encodeURIComponent(user.username)}/permission`;
      const answer = await orNull(async () => request('GET', path, await tokenFor(installationId)));
      if (answer === null) {
        return false;
      }
      // Names can be changed and then taken by somebody else, but IDs cannot.
      const isSamePerson = String(readId(answer, 'user.id')) === user.githubId;
      return isSamePerson && ['admin', 'write'].includes(readText(answer, 'permission'));
    },

    findRepository: async (fullName) => {
      const installation = await orNull(() =>
        request('GET', `/repos/${fullName}/installation`, createAppToken(settings)),
      );
      if (installation === null) {
        return null;
      }
      const installationId = String(readId(installation, 'id'));
      const token = await tokenFor(installationId);
      const repository = await request('GET', `/repos/${fullName}`, token);
      const file = await send('GET', `/repos/${fullName}/contents/spawnr.yml`, token);
      return {
        // GitHub's own spelling, because the name can be typed in any letter case.
        fullName: readText(repository, 'full_name'),
        installationId,
        hasSpawnrFile: file.ok,
      };
    },

    installUrl: async () => {
      const app = await request('GET', '/app', createAppToken(settings));
      return `https://github.com/apps/${readText(app, 'slug')}/installations/new`;
    },
  };
}

/** GitHub answers 404 when something does not exist or the App may not see it. */
async function orNull(ask: () => Promise<unknown>): Promise<unknown> {
  try {
    return await ask();
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

async function exchangeCode(settings: GitHubSettings, code: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        code,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    // The original error is left out, because it could contain the request.
    throw new GitHubError('GitHub could not be reached during the login.');
  }
  const answer: unknown = response.ok ? await response.json() : null;
  // For a wrong or old code, GitHub answers 200 with an error inside.
  if (typeof answer !== 'object' || answer === null || !('access_token' in answer)) {
    throw new GitHubError('GitHub did not accept the login code.', response.status);
  }
  return readText(answer, 'access_token');
}

import { createSign } from 'node:crypto';

const GITHUB_API = 'https://api.github.com';

export interface AppKeys {
  appId: string;
  privateKey: string;
}

/** GitHub refused a request or could not be reached. */
export class GitHubError extends Error {
  /** `status` is empty when GitHub could not be reached. */
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export async function request(method: string, path: string, token?: string): Promise<unknown> {
  const response = await send(method, path, token);
  if (!response.ok) {
    // Without the path, because it can contain a temporary code.
    throw new GitHubError(`GitHub refused a request: ${String(response.status)}.`, response.status);
  }
  return response.json();
}

export async function send(method: string, path: string, token?: string): Promise<Response> {
  try {
    return await fetch(`${GITHUB_API}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new GitHubError(`GitHub could not be reached: ${describe(error)}`);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown reason';
}

/** A short proof, signed with the private key, that a request comes from the App. */
export function createAppToken({ appId, privateKey }: AppKeys): string {
  const now = Math.floor(Date.now() / 1000);
  // One minute earlier, because the clocks of two computers are never equal.
  const claims = { iat: now - 60, exp: now + 540, iss: appId };
  const content = [{ alg: 'RS256', typ: 'JWT' }, claims]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.');
  const signature = createSign('RSA-SHA256').update(content).sign(privateKey, 'base64url');
  return `${content}.${signature}`;
}

import { GitHubError } from './client.js';
import type { GitHubGateway } from './gateway.js';

const FRESH = 60 * 1000;
const USABLE = 60 * 60 * 1000;

/**
 * Remembers whether a user has write access. The page asks for the status every
 * 3 seconds, and GitHub limits how often it can be asked.
 *
 * An answer is used for one minute. If GitHub cannot be reached, the last answer
 * is used for up to one hour, so a short network problem does not close the page.
 */
export function rememberAccess(
  canWrite: GitHubGateway['canWrite'],
  now: () => number = Date.now,
): GitHubGateway['canWrite'] {
  const answers = new Map<string, { isAllowed: boolean; time: number }>();

  return async (repository, installationId, user) => {
    const key = `${user.githubId} ${repository.toLowerCase()}`;
    const known = answers.get(key);
    const age = known ? now() - known.time : Infinity;
    if (known && age < FRESH) {
      return known.isAllowed;
    }
    try {
      const isAllowed = await canWrite(repository, installationId, user);
      answers.set(key, { isAllowed, time: now() });
      return isAllowed;
    } catch (error) {
      const isUnreachable =
        error instanceof GitHubError && (error.status === undefined || error.status >= 500);
      if (known && isUnreachable && age < USABLE) {
        console.warn(`Using the last known access to ${repository}. ${error.message}`);
        return known.isAllowed;
      }
      throw error;
    }
  };
}

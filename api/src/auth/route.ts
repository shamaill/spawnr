import { randomBytes } from 'node:crypto';
import { type CookieOptions, type Request, type Response, Router } from 'express';
import type { Pool } from 'pg';
import { GitHubError } from '../github/client.js';
import type { GitHubGateway } from '../github/gateway.js';
import { readCookie, SESSION_COOKIE } from './guards.js';
import { createSession, deleteSession, SESSION_DAYS } from './sessions.js';

const STATE_COOKIE = 'spawnr_login';
const TEN_MINUTES = 10 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

export interface AuthDependencies {
  pool: Pool;
  github: GitHubGateway;
  dashboardUrl: string;
}

export function createAuthRouter({ pool, github, dashboardUrl }: AuthDependencies): Router {
  const router = Router();
  const cookie: CookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: dashboardUrl.startsWith('https:'),
    path: '/',
  };

  router.get('/github', (_request, response) => {
    // GitHub sends this value back. It proves that this browser started the login.
    const state = randomBytes(24).toString('base64url');
    response.cookie(STATE_COOKIE, state, { ...cookie, maxAge: TEN_MINUTES });
    response.redirect(github.signInUrl(state));
  });

  router.get('/github/callback', async (request, response) => {
    if (readCookie(request, STATE_COOKIE) === null && request.query.moved === undefined) {
      moveToDashboard(request, response, dashboardUrl);
      return;
    }
    const { code, state } = request.query;
    const isExpected = typeof state === 'string' && state === readCookie(request, STATE_COOKIE);
    response.clearCookie(STATE_COOKIE, cookie);
    if (!isExpected || typeof code !== 'string') {
      // Also happens when the user chooses Cancel on GitHub.
      response.redirect(`${dashboardUrl}/#/login-failed`);
      return;
    }
    try {
      const token = await createSession(pool, await github.readUser(code));
      response.cookie(SESSION_COOKIE, token, { ...cookie, maxAge: SESSION_DAYS * DAY });
      response.redirect(`${dashboardUrl}/`);
    } catch (error) {
      if (!(error instanceof GitHubError)) {
        throw error;
      }
      console.error('The login failed:', error.message);
      response.redirect(`${dashboardUrl}/#/login-failed`);
    }
  });

  router.post('/logout', async (request, response) => {
    const token = readCookie(request, SESSION_COOKIE);
    if (token !== null) {
      await deleteSession(pool, token);
    }
    response.clearCookie(SESSION_COOKIE, cookie).status(204).end();
  });

  return router;
}

/**
 * Locally, GitHub sends the browser back to "localhost", but the dashboard and its
 * cookies belong to "spawnr.localhost". "moved" stops an endless circle when the
 * browser has no cookie there either.
 */
function moveToDashboard(request: Request, response: Response, dashboardUrl: string): void {
  const target = new URL(request.originalUrl, dashboardUrl);
  // A path such as "//example.com" must not lead to another site.
  if (target.origin !== dashboardUrl) {
    response.status(400).json({ message: 'This address is not valid.' });
    return;
  }
  target.searchParams.set('moved', '1');
  response.redirect(target.href);
}

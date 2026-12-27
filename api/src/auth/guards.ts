import type { Request, RequestHandler, Response } from 'express';
import type { Pool } from 'pg';
import { findSessionUser, type User } from './sessions.js';

export const SESSION_COOKIE = 'spawnr_session';

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.get('Cookie') ?? '').split(';')) {
    const [key, value] = part.trim().split('=');
    if (key === name && value) {
      return value;
    }
  }
  return null;
}

/** Continues only for a signed-in user. */
export function requireUser(pool: Pool): RequestHandler {
  return async (request, response, next) => {
    const token = readCookie(request, SESSION_COOKIE);
    const user = token === null ? null : await findSessionUser(pool, token);
    if (user === null) {
      response.status(401).json({ message: 'Please sign in.' });
      return;
    }
    response.locals.user = user;
    next();
  };
}

export function currentUser(response: Response): User {
  return response.locals.user as User;
}

/**
 * Refuses changes that do not come from the dashboard's own page. The copies run
 * code from a PR and share a parent name with the dashboard, so the browser would
 * send the session cookie with their requests too.
 */
export function requireDashboardOrigin(dashboardUrl: string): RequestHandler {
  return (request, response, next) => {
    if (request.method !== 'GET' && request.get('Origin') !== dashboardUrl) {
      response.status(403).json({ message: 'This request does not come from the dashboard.' });
      return;
    }
    next();
  };
}

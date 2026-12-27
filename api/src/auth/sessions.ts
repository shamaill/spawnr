import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import type { GitHubUser } from '../github/gateway.js';

export const SESSION_DAYS = 7;

export interface User extends GitHubUser {
  id: string;
}

/** Saves the user and returns the token for the cookie. */
export async function createSession(pool: Pool, user: GitHubUser): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await pool.query('DELETE FROM sessions WHERE expires_at < now()');
  await pool.query(
    `WITH signed_in AS (
       INSERT INTO users (github_id, username, avatar_url) VALUES ($1, $2, $3)
       ON CONFLICT (github_id) DO UPDATE
       SET username = excluded.username, avatar_url = excluded.avatar_url
       RETURNING id
     )
     INSERT INTO sessions (token_hash, user_id, expires_at)
     SELECT $4, id, now() + make_interval(days => $5) FROM signed_in`,
    [user.githubId, user.username, user.avatarUrl, hash(token), SESSION_DAYS],
  );
  return token;
}

export async function findSessionUser(pool: Pool, token: string): Promise<User | null> {
  const result = await pool.query<User>(
    `SELECT u.id, u.github_id AS "githubId", u.username, u.avatar_url AS "avatarUrl"
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hash(token)],
  );
  return result.rows[0] ?? null;
}

export async function deleteSession(pool: Pool, token: string): Promise<void> {
  await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hash(token)]);
}

// The token is long and random, so a fast hash is enough. Passwords would need a slow one.
function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

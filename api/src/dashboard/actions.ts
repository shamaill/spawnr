import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../database.js';
import { addJob, cancelWaitingJobs, type JobType } from '../jobs.js';

export type Action = 'compare' | 'reset' | 'restart' | 'delete';

const JOB: Record<Action, JobType> = {
  compare: 'compare',
  reset: 'reset',
  restart: 'create',
  delete: 'delete',
};

/** Which status the copies must have. */
const ALLOWED: Record<Action, string[]> = {
  compare: ['ready'],
  reset: ['ready'],
  restart: ['deleted', 'failed'],
  delete: ['ready', 'failed'],
};

/**
 * Adds the job for a button on the PR page. Returns why it was not possible, or
 * null. A second click while the job still waits or runs changes nothing.
 */
export async function startAction(
  pool: Pool,
  pullRequestId: string,
  action: Action,
): Promise<string | null> {
  return inTransaction(pool, async (client) => {
    // FOR UPDATE: two clicks at the same moment are handled one after the other.
    const found = await client.query<{ status: string; is_open: boolean }>(
      'SELECT status, is_open FROM pull_requests WHERE id = $1 FOR UPDATE',
      [pullRequestId],
    );
    const pullRequest = found.rows[0];
    if (!pullRequest) {
      return 'This PR no longer exists.';
    }
    const active = await listActiveJobs(client, pullRequestId);
    if (active.includes(JOB[action])) {
      return null;
    }
    if (action === 'restart' && !pullRequest.is_open) {
      return 'This PR is closed on GitHub, so its copies cannot be started again.';
    }
    if (!ALLOWED[action].includes(pullRequest.status)) {
      return `This is not possible while the copies have the status "${pullRequest.status}".`;
    }
    // Reset and delete make a comparison useless. Everything else must finish first.
    const isBlocked = active.some((type) => action === 'compare' || type !== 'compare');
    if (isBlocked) {
      return 'Another task is still running. Please wait until it has finished.';
    }
    await cancelWaitingJobs(client, pullRequestId);
    await addJob(client, pullRequestId, JOB[action]);
    if (action === 'restart') {
      await client.query(
        `UPDATE pull_requests SET status = 'waiting', error = NULL, updated_at = now()
         WHERE id = $1`,
        [pullRequestId],
      );
    }
    return null;
  });
}

async function listActiveJobs(client: PoolClient, pullRequestId: string): Promise<string[]> {
  const result = await client.query<{ type: string }>(
    `SELECT type FROM jobs WHERE pull_request_id = $1 AND status IN ('queued', 'running')`,
    [pullRequestId],
  );
  return result.rows.map((row) => row.type);
}

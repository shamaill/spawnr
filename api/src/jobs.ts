import type { PoolClient } from 'pg';

export type JobType = 'create' | 'update_after' | 'reset' | 'compare' | 'delete';

/** The API only adds jobs. The worker does them. */
export async function addJob(
  client: PoolClient,
  pullRequestId: string,
  type: JobType,
): Promise<void> {
  await client.query('INSERT INTO jobs (pull_request_id, type) VALUES ($1, $2)', [
    pullRequestId,
    type,
  ]);
}

export async function cancelWaitingJobs(client: PoolClient, pullRequestId: string): Promise<void> {
  await client.query(
    `UPDATE jobs SET status = 'cancelled', finished_at = now()
     WHERE pull_request_id = $1 AND status = 'queued'`,
    [pullRequestId],
  );
}

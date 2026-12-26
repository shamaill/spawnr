import type { Pool, PoolClient } from 'pg';
import type {
  BuildFinished,
  PullRequestChanged,
  PullRequestClosed,
  SpawnrEvent,
} from './events.js';

/**
 * Saves what an event means for Spawnr and returns a short description. It only
 * changes the database. The real work happens later, in the worker.
 *
 * Everything is one transaction. If a step fails, the delivery ID is not saved
 * either, so the same event can be sent again.
 */
export async function handleDelivery(
  pool: Pool,
  deliveryId: string,
  event: SpawnrEvent,
): Promise<string> {
  const client = await pool.connect();
  let isBroken = false;
  try {
    await client.query('BEGIN');
    const outcome = (await isNewDelivery(client, deliveryId))
      ? await applyEvent(client, event)
      : 'Ignored: this event was already received.';
    await client.query('COMMIT');
    return outcome;
  } catch (error) {
    await client.query('ROLLBACK').catch((rollbackError: unknown) => {
      isBroken = true;
      console.error('Could not undo a failed event:', rollbackError);
    });
    throw error;
  } finally {
    // true removes a connection from the pool that cannot be used again.
    client.release(isBroken);
  }
}

async function isNewDelivery(client: PoolClient, deliveryId: string): Promise<boolean> {
  const result = await client.query(
    'INSERT INTO webhook_deliveries (delivery_id) VALUES ($1) ON CONFLICT DO NOTHING',
    [deliveryId],
  );
  return result.rowCount === 1;
}

async function applyEvent(client: PoolClient, event: SpawnrEvent): Promise<string> {
  if (event.type === 'ignored') {
    return `Ignored: ${event.reason}`;
  }
  const projectId = await findProject(client, event.repository, event.installationId);
  if (projectId === null) {
    return `Ignored: ${event.repository} is not a Spawnr project.`;
  }
  switch (event.type) {
    case 'pull_request_changed':
      return saveNewCommit(client, projectId, event);
    case 'pull_request_closed':
      return closePullRequest(client, projectId, event);
    case 'build_finished':
      return finishBuild(client, projectId, event);
  }
}

async function findProject(
  client: PoolClient,
  repository: string,
  installationId: number,
): Promise<string | null> {
  // The installation ID changes when the GitHub App is removed and installed
  // again, so the newest one is saved.
  const result = await client.query<{ id: string }>(
    `UPDATE projects SET installation_id = $2
     WHERE lower(repo_full_name) = lower($1) RETURNING id`,
    [repository, installationId],
  );
  return result.rows[0]?.id ?? null;
}

async function saveNewCommit(
  client: PoolClient,
  projectId: string,
  event: PullRequestChanged,
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `INSERT INTO pull_requests (project_id, number, title, author, after_sha, status)
     VALUES ($1, $2, $3, $4, $5, 'building')
     ON CONFLICT (project_id, number) DO UPDATE
     SET title = excluded.title, after_sha = excluded.after_sha, status = 'building',
         is_open = true, error = NULL, updated_at = now()
     RETURNING id`,
    [projectId, event.number, event.title, event.author, event.commit],
  );
  for (const { id } of result.rows) {
    // Only the newest commit matters, and its images are not built yet.
    await cancelWaitingJobs(client, id);
  }
  return `PR ${String(event.number)}: building ${event.commit}`;
}

async function closePullRequest(
  client: PoolClient,
  projectId: string,
  event: PullRequestClosed,
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `UPDATE pull_requests SET is_open = false, updated_at = now()
     WHERE project_id = $1 AND number = $2 RETURNING id`,
    [projectId, event.number],
  );
  const pullRequest = result.rows[0];
  if (!pullRequest) {
    return `Ignored: Spawnr does not know PR ${String(event.number)}.`;
  }
  await cancelWaitingJobs(client, pullRequest.id);
  await addJob(client, pullRequest.id, 'delete');
  return `PR ${String(event.number)}: closed, added a delete job`;
}

async function finishBuild(
  client: PoolClient,
  projectId: string,
  event: BuildFinished,
): Promise<string> {
  // A build of an older commit finds no PR here, because after_sha has changed.
  const result = await client.query<{ id: string; number: number; before_url: string | null }>(
    `UPDATE pull_requests SET status = $3, error = $4, updated_at = now()
     WHERE project_id = $1 AND after_sha = $2 AND is_open
     RETURNING id, number, before_url`,
    [
      projectId,
      event.commit,
      event.succeeded ? 'waiting' : 'failed',
      event.succeeded ? null : `The build ended with "${event.conclusion}": ${event.link}`,
    ],
  );
  if (result.rows.length === 0) {
    return `Ignored: no open PR has ${event.commit} as its newest commit.`;
  }
  const outcomes = [];
  for (const { id, number, before_url: beforeUrl } of result.rows) {
    await cancelWaitingJobs(client, id);
    if (!event.succeeded) {
      outcomes.push(`PR ${String(number)}: the build failed`);
      continue;
    }
    // before_url is only set while a complete Before copy runs.
    const job = beforeUrl === null ? 'create' : 'update_after';
    await addJob(client, id, job);
    outcomes.push(`PR ${String(number)}: added the job ${job}`);
  }
  return outcomes.join('; ');
}

async function cancelWaitingJobs(client: PoolClient, pullRequestId: string): Promise<void> {
  await client.query(
    `UPDATE jobs SET status = 'cancelled', finished_at = now()
     WHERE pull_request_id = $1 AND status = 'queued'`,
    [pullRequestId],
  );
}

async function addJob(
  client: PoolClient,
  pullRequestId: string,
  type: 'create' | 'update_after' | 'delete',
): Promise<void> {
  await client.query('INSERT INTO jobs (pull_request_id, type) VALUES ($1, $2)', [
    pullRequestId,
    type,
  ]);
}

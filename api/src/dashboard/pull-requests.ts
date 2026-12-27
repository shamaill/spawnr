import { type Request, type Response, Router } from 'express';
import type { Pool } from 'pg';
import { currentUser } from '../auth/guards.js';
import type { GitHubGateway } from '../github/gateway.js';
import { type Action, startAction } from './actions.js';
import { isId, NOT_FOUND } from './ids.js';

interface PullRequestDetails {
  id: string;
  projectId: string;
  repository: string;
  installationId: string;
  [column: string]: unknown;
}

interface Dependencies {
  pool: Pool;
  canWrite: GitHubGateway['canWrite'];
}

export function createPullRequestsRouter({ pool, canWrite }: Dependencies): Router {
  const router = Router();

  /** Answers 404 itself and returns null when the user may not see the PR. */
  async function open(
    request: Request<{ id: string }>,
    response: Response,
  ): Promise<PullRequestDetails | null> {
    const found = await findPullRequest(pool, request.params.id);
    if (
      found &&
      (await canWrite(found.repository, found.installationId, currentUser(response)))
    ) {
      return found;
    }
    response.status(404).json(NOT_FOUND);
    return null;
  }

  router.get('/:id', async (request, response) => {
    const found = await open(request, response);
    if (found) {
      const job = await findNewestJob(pool, found.id);
      // JSON leaves out undefined. The page has no use for this ID.
      response.json({ ...found, installationId: undefined, job });
    }
  });

  router.get('/:id/changes', async (request, response) => {
    const found = await open(request, response);
    if (found) {
      const result = await pool.query<{ result: unknown; createdAt: Date }>(
        `SELECT result, created_at AS "createdAt" FROM comparisons
         WHERE pull_request_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [found.id],
      );
      response.json({ comparison: result.rows[0] ?? null });
    }
  });

  router.get('/:id/logs', async (request, response) => {
    const found = await open(request, response);
    if (found) {
      const result = await pool.query(
        `SELECT copy, service, text, created_at AS "createdAt" FROM logs
         WHERE pull_request_id = $1 ORDER BY id`,
        [found.id],
      );
      response.json(result.rows);
    }
  });

  router.post('/:id/used', async (request, response) => {
    const found = await open(request, response);
    if (found) {
      await pool.query('UPDATE pull_requests SET last_used_at = now() WHERE id = $1', [found.id]);
      response.status(204).end();
    }
  });

  const addAction = (action: Action) => async (request: Request<{ id: string }>, response: Response) => {
    const found = await open(request, response);
    if (found) {
      const problem = await startAction(pool, found.id, action);
      if (problem === null) {
        response.status(202).json({ message: 'The job was added.' });
      } else {
        response.status(409).json({ message: problem });
      }
    }
  };
  router.post('/:id/compare', addAction('compare'));
  router.post('/:id/reset', addAction('reset'));
  router.post('/:id/restart', addAction('restart'));
  router.delete('/:id/copies', addAction('delete'));

  return router;
}

async function findPullRequest(pool: Pool, id: string): Promise<PullRequestDetails | undefined> {
  if (!isId(id)) {
    return undefined;
  }
  const result = await pool.query<PullRequestDetails>(
    `SELECT p.id, p.project_id AS "projectId", r.repo_full_name AS repository,
            r.installation_id AS "installationId", p.number, p.title, p.author, p.status,
            p.is_open AS "isOpen", p.error, p.before_sha AS "beforeSha", p.after_sha AS "afterSha",
            p.before_note AS "beforeNote", p.before_url AS "beforeUrl", p.after_url AS "afterUrl",
            p.updated_at AS "updatedAt"
     FROM pull_requests p JOIN projects r ON r.id = p.project_id WHERE p.id = $1`,
    [id],
  );
  return result.rows[0];
}

/** What the worker does now or did last. The page shows it next to the status. */
async function findNewestJob(pool: Pool, pullRequestId: string): Promise<unknown> {
  const result = await pool.query<{ type: string; status: string; error: string | null }>(
    `SELECT type, status, error FROM jobs
     WHERE pull_request_id = $1 AND status <> 'cancelled' ORDER BY id DESC LIMIT 1`,
    [pullRequestId],
  );
  return result.rows[0] ?? null;
}

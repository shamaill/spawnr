import express, { type Request, Router } from 'express';
import type { Pool } from 'pg';
import { currentUser } from '../auth/guards.js';
import type { GitHubGateway } from '../github/gateway.js';
import { readValue } from '../webhooks/payload.js';
import { isId, NOT_FOUND } from './ids.js';

// The same rule as in the worker. It also keeps "..", "?" and "#" out of GitHub's addresses.
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

interface Project {
  id: string;
  repository: string;
  installationId: string;
}

interface Dependencies {
  pool: Pool;
  github: GitHubGateway;
  canWrite: GitHubGateway['canWrite'];
}

export function createProjectsRouter({ pool, github, canWrite }: Dependencies): Router {
  const router = Router();

  router.get('/', async (_request, response) => {
    const user = currentUser(response);
    const projects = await listProjects(pool);
    const isAllowed = await Promise.all(
      projects.map((project) => canWrite(project.repository, project.installationId, user)),
    );
    response.json(projects.filter((_project, index) => isAllowed[index]).map(describe));
  });

  router.post('/', express.json(), async (request, response) => {
    const name = readRepositoryName(request);
    if (name === null) {
      response.status(400).json({ message: 'Enter the repository as owner/name.' });
      return;
    }
    const found = await github.findRepository(name);
    // Not remembered: somebody who just got write access should not have to wait.
    if (!found || !(await github.canWrite(found.fullName, found.installationId, currentUser(response)))) {
      const link = await github.installUrl();
      response.status(404).json({
        message: `Spawnr cannot use ${name}. Install the GitHub App on it and check that you have write access: ${link}`,
      });
      return;
    }
    if (!found.hasSpawnrFile) {
      response.status(400).json({ message: `${found.fullName} has no spawnr.yml on its main branch.` });
      return;
    }
    const result = await pool.query<Project>(
      `INSERT INTO projects (repo_full_name, installation_id, created_by) VALUES ($1, $2, $3)
       ON CONFLICT (repo_full_name) DO UPDATE SET installation_id = excluded.installation_id
       RETURNING id, repo_full_name AS repository, installation_id AS "installationId"`,
      [found.fullName, found.installationId, currentUser(response).id],
    );
    response.status(201).json(result.rows.map(describe)[0]);
  });

  router.get('/:id/prs', async (request, response) => {
    const project = await findProject(pool, request.params.id);
    if (
      !project ||
      !(await canWrite(project.repository, project.installationId, currentUser(response)))
    ) {
      response.status(404).json(NOT_FOUND);
      return;
    }
    const result = await pool.query(
      `SELECT id, number, title, author, status, is_open AS "isOpen", updated_at AS "updatedAt"
       FROM pull_requests WHERE project_id = $1 ORDER BY is_open DESC, number DESC`,
      [project.id],
    );
    response.json({ ...describe(project), pullRequests: result.rows });
  });

  return router;
}

function describe({ id, repository }: Project): { id: string; repository: string } {
  return { id, repository };
}

function readRepositoryName(request: Request): string | null {
  const value = readValue(request.body, 'repository');
  const name = typeof value === 'string' ? value.trim() : '';
  return REPOSITORY.test(name) ? name : null;
}

const SELECT_PROJECT =
  'SELECT id, repo_full_name AS repository, installation_id AS "installationId" FROM projects';

async function listProjects(pool: Pool): Promise<Project[]> {
  return (await pool.query<Project>(`${SELECT_PROJECT} ORDER BY lower(repo_full_name)`)).rows;
}

async function findProject(pool: Pool, id: string): Promise<Project | undefined> {
  if (!isId(id)) {
    return undefined;
  }
  return (await pool.query<Project>(`${SELECT_PROJECT} WHERE id = $1`, [id])).rows[0];
}

import { Router } from 'express';
import { type AuthDependencies, createAuthRouter } from '../auth/route.js';
import { currentUser, requireDashboardOrigin, requireUser } from '../auth/guards.js';
import { rememberAccess } from '../github/access.js';
import { createProjectsRouter } from './projects.js';
import { createPullRequestsRouter } from './pull-requests.js';

/** Everything the dashboard uses. Only the login works without a signed-in user. */
export function createDashboardRouter({ pool, github, dashboardUrl }: AuthDependencies): Router {
  const canWrite = rememberAccess(github.canWrite);
  const router = Router();

  router.use(requireDashboardOrigin(dashboardUrl));
  router.use('/auth', createAuthRouter({ pool, github, dashboardUrl }));
  router.use(requireUser(pool));

  router.get('/me', (_request, response) => {
    const { username, avatarUrl } = currentUser(response);
    response.json({ username, avatarUrl });
  });
  router.use('/projects', createProjectsRouter({ pool, github, canWrite }));
  router.use('/prs', createPullRequestsRouter({ pool, canWrite }));
  return router;
}

import { randomBytes } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  type AppAddresses,
  type AppKeys,
  buildManifest,
  type InstalledRepository,
  type NewApp,
  type Owner,
} from './github-app.js';

export interface SetupDependencies {
  /** The keys of an App that already exists. */
  keys: AppKeys | null;
  addresses: AppAddresses;
  /** The file that keeps the keys. */
  settingsFile: string;
  /** Starts the name of the App. */
  namePrefix: string;
  readNewApp: (code: string) => Promise<NewApp>;
  readApp: (keys: AppKeys) => Promise<{ slug: string; owner: Owner }>;
  listInstalledRepositories: (keys: AppKeys) => Promise<InstalledRepository[]>;
  saveNewApp: (app: NewApp) => Promise<void>;
  saveProjects: (owner: Owner, repositories: InstalledRepository[]) => Promise<void>;
  onFinished: () => void;
}

/** The small local page that creates and installs the GitHub App. */
export function createSetupApp(dependencies: SetupDependencies): Express {
  let { keys } = dependencies;
  // GitHub sends this value back. It proves that the answer belongs to this page.
  const state = randomBytes(24).toString('hex');
  const app = express();

  app.get('/', async (_request, response) => {
    if (keys === null) {
      response.send(renderCreatePage(dependencies, state));
      return;
    }
    const { slug } = await dependencies.readApp(keys);
    response.send(renderInstallPage(slug));
  });

  app.get('/created', async (request, response) => {
    const { code } = request.query;
    if (request.query.state !== state || typeof code !== 'string' || code === '') {
      response.status(400).send(renderPage('This link is not valid', '<a href="/">Start again</a>'));
      return;
    }
    // Reloading this page must not ask for the keys again: the code works once.
    if (keys === null) {
      const newApp = await dependencies.readNewApp(code);
      await dependencies.saveNewApp(newApp);
      keys = newApp;
    }
    response.redirect('/');
  });

  app.get('/installed', async (_request, response) => {
    if (keys === null) {
      response.redirect('/');
      return;
    }
    const { slug, owner } = await dependencies.readApp(keys);
    const repositories = await dependencies.listInstalledRepositories(keys);
    const usable = repositories.filter((repository) => repository.hasSpawnrFile);
    if (usable.length === 0) {
      response.send(renderInstallPage(slug, 'None of the chosen repositories has a spawnr.yml.'));
      return;
    }
    await dependencies.saveProjects(owner, usable);
    response.send(renderFinishedPage(usable));
    dependencies.onFinished();
  });

  // Express knows an error handler by its four parameters.
  app.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    console.error('The setup failed:', error);
    if (response.headersSent) {
      next(error);
      return;
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    response
      .status(500)
      .send(renderPage('Something went wrong', `<p>${escape(message)}</p><a href="/">Try again</a>`));
  });

  return app;
}

function renderCreatePage(
  { addresses, settingsFile, namePrefix }: SetupDependencies,
  state: string,
): string {
  // The name must be free on all of GitHub, so a random ending avoids a refusal.
  const name = `${namePrefix}-${randomBytes(3).toString('hex')}`;
  const manifest = JSON.stringify(buildManifest(name, addresses));
  return renderPage(
    'Step 1 of 2: create the GitHub App',
    `<p>GitHub opens with everything filled in. Choose <b>Create GitHub App</b> there.
     The keys are saved in your ${escape(settingsFile)} file and are never shown.</p>
     <form action="https://github.com/settings/apps/new?state=${state}" method="post">
       <input type="hidden" name="manifest" value="${escape(manifest)}">
       <button>Create the GitHub App</button>
     </form>`,
  );
}

function renderInstallPage(slug: string, problem = ''): string {
  const link = `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`;
  return renderPage(
    'Step 2 of 2: install the GitHub App',
    `${problem ? `<p><b>${escape(problem)}</b></p>` : ''}
     <p>On GitHub, choose <b>Only select repositories</b>, pick
     <b>food-delivery-demo</b> and choose <b>Install</b>.</p>
     <a class="button" href="${link}">Install the GitHub App</a>`,
  );
}

function renderFinishedPage(repositories: InstalledRepository[]): string {
  const names = repositories.map(({ fullName }) => `<li>${escape(fullName)}</li>`).join('');
  return renderPage('Done', `<p>Spawnr now watches:</p><ul>${names}</ul><p>Close this page.</p>`);
}

function renderPage(title: string, content: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Spawnr setup</title>
    <style>
      body { font: 18px/1.5 system-ui; max-width: 36rem; margin: 4rem auto; padding: 0 1rem; }
      button, .button { display: inline-block; font: inherit; font-weight: 600; color: white;
        background: #1f6feb; border: 0; border-radius: 6px; padding: .7rem 1.2rem;
        text-decoration: none; cursor: pointer; }
    </style>
  </head>
  <body><h1>${title}</h1>${content}</body>
</html>`;
}

function escape(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

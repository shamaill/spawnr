import { readCommit, readId, readText, readValue } from './payload.js';

/** The build workflow that every app must have. Other workflows are ignored. */
const BUILD_WORKFLOW = '.github/workflows/spawnr-build.yml';

interface FromRepository {
  repository: string;
  installationId: number;
}

export interface PullRequestChanged extends FromRepository {
  type: 'pull_request_changed';
  number: number;
  title: string;
  author: string;
  commit: string;
}

export interface PullRequestClosed extends FromRepository {
  type: 'pull_request_closed';
  number: number;
}

export interface BuildFinished extends FromRepository {
  type: 'build_finished';
  commit: string;
  succeeded: boolean;
  conclusion: string;
  link: string;
}

export interface Ignored {
  type: 'ignored';
  reason: string;
}

export type SpawnrEvent = PullRequestChanged | PullRequestClosed | BuildFinished | Ignored;

/** Turns an event from GitHub into what it means for Spawnr. */
export function parseEvent(name: string, payload: unknown): SpawnrEvent {
  switch (name) {
    case 'pull_request':
      return parsePullRequest(payload);
    case 'workflow_run':
      return parseWorkflowRun(payload);
    default:
      return ignored(`Spawnr does not use the event ${name}.`);
  }
}

function parsePullRequest(payload: unknown): SpawnrEvent {
  const action = readText(payload, 'action');
  const isChange = ['opened', 'reopened', 'synchronize'].includes(action);
  if (!isChange && action !== 'closed') {
    return ignored(`Spawnr does not use the action ${action}.`);
  }
  // The code of a fork can come from anyone, so it must never run here.
  if (isFromFork(payload)) {
    return ignored('The PR comes from a fork.');
  }
  const pullRequest = {
    ...readRepository(payload),
    number: readId(payload, 'pull_request.number'),
  };
  if (!isChange) {
    return { type: 'pull_request_closed', ...pullRequest };
  }
  return {
    type: 'pull_request_changed',
    ...pullRequest,
    title: readText(payload, 'pull_request.title'),
    author: readText(payload, 'pull_request.user.login'),
    commit: readCommit(payload, 'pull_request.head.sha'),
  };
}

function isFromFork(payload: unknown): boolean {
  // GitHub sends null when the fork was deleted.
  if (readValue(payload, 'pull_request.head.repo') === null) {
    return true;
  }
  return (
    readId(payload, 'pull_request.head.repo.id') !== readId(payload, 'pull_request.base.repo.id')
  );
}

function parseWorkflowRun(payload: unknown): SpawnrEvent {
  if (readText(payload, 'action') !== 'completed') {
    return ignored('The workflow has not finished.');
  }
  // GitHub can add the branch to the path, for example "build.yml@main".
  const workflow = readText(payload, 'workflow_run.path').split('@')[0];
  if (workflow !== BUILD_WORKFLOW) {
    return ignored('This is not the Spawnr build workflow.');
  }
  if (readText(payload, 'workflow_run.event') !== 'pull_request') {
    return ignored('The build does not belong to a PR.');
  }
  const conclusion = readText(payload, 'workflow_run.conclusion');
  return {
    type: 'build_finished',
    ...readRepository(payload),
    commit: readCommit(payload, 'workflow_run.head_sha'),
    succeeded: conclusion === 'success',
    conclusion,
    link: readText(payload, 'workflow_run.html_url'),
  };
}

function readRepository(payload: unknown): FromRepository {
  return {
    repository: readText(payload, 'repository.full_name'),
    installationId: readId(payload, 'installation.id'),
  };
}

function ignored(reason: string): Ignored {
  return { type: 'ignored', reason };
}

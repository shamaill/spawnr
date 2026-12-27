import type { Comparison } from './comparison';

export type Status = 'waiting' | 'building' | 'starting' | 'ready' | 'failed' | 'deleted';

export interface User {
  username: string;
  avatarUrl: string | null;
}

export interface Project {
  id: string;
  repository: string;
}

export interface PullRequestSummary {
  id: string;
  number: number;
  title: string;
  author: string;
  status: Status;
  isOpen: boolean;
  updatedAt: string;
}

export interface PullRequest extends PullRequestSummary {
  projectId: string;
  repository: string;
  error: string | null;
  beforeSha: string | null;
  afterSha: string;
  beforeNote: string | null;
  beforeUrl: string | null;
  afterUrl: string | null;
  job: Job | null;
}

/** What the worker does now, or did last. */
export interface Job {
  type: 'create' | 'update_after' | 'reset' | 'compare' | 'delete';
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  error: string | null;
}

export interface Log {
  copy: 'before' | 'after';
  service: string;
  text: string;
}

export interface SavedComparison {
  result: Comparison;
  createdAt: string;
}

/** The browser sends this event to the whole page when a session has ended. */
export const SIGNED_OUT = 'spawnr:signed-out';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const getUser = () => send<User>('GET', '/me');
export const signOut = () => send('POST', '/auth/logout');
export const listProjects = () => send<Project[]>('GET', '/projects');
export const addProject = (repository: string) =>
  send<Project>('POST', '/projects', { repository });
export const listPullRequests = (projectId: string) =>
  send<Project & { pullRequests: PullRequestSummary[] }>('GET', `/projects/${projectId}/prs`);

export const getPullRequest = (id: string) => send<PullRequest>('GET', `/prs/${id}`);
export const getLogs = (id: string) => send<Log[]>('GET', `/prs/${id}/logs`);
export const getChanges = (id: string) =>
  send<{ comparison: SavedComparison | null }>('GET', `/prs/${id}/changes`);
export const saveUse = (id: string) => send('POST', `/prs/${id}/used`);
export const compare = (id: string) => send('POST', `/prs/${id}/compare`);
export const reset = (id: string) => send('POST', `/prs/${id}/reset`);
export const restart = (id: string) => send('POST', `/prs/${id}/restart`);
export const deleteCopies = (id: string) => send('DELETE', `/prs/${id}/copies`);

async function send<T = void>(method: string, path: string, body?: object): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    ...(body && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (response.status === 401) {
    window.dispatchEvent(new Event(SIGNED_OUT));
  }
  if (!response.ok) {
    throw new ApiError(await readMessage(response), response.status);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

async function readMessage(response: Response): Promise<string> {
  try {
    const { message } = (await response.json()) as { message?: string };
    return message ?? NO_ANSWER;
  } catch {
    // The answer is not JSON when the API does not run and Vite answers instead.
    return NO_ANSWER;
  }
}

const NO_ANSWER = "Spawnr's API does not answer.";

export function errorMessage(error: unknown): string {
  // fetch throws a TypeError when there is no connection at all.
  return error instanceof ApiError ? error.message : NO_ANSWER;
}

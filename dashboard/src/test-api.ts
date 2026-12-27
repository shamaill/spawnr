import { vi } from 'vitest';
import type { PullRequest } from './api';

type Answer = [status: number, body?: unknown];

export const fetchMock = vi.fn<(url: string, options: RequestInit) => Promise<Response>>();

/** Answers each request from a list such as { 'GET /api/me': [200, user] }. */
export function mockApi(answers: Record<string, Answer>): void {
  const all: Record<string, Answer> = {
    'GET /api/me': [200, { username: 'student', avatarUrl: null }],
    'POST /api/prs/1/used': [204],
    'GET /api/prs/1/changes': [200, { comparison: null }],
    ...answers,
  };
  fetchMock.mockImplementation((url, options) => {
    const request = `${options.method ?? 'GET'} ${url}`;
    const answer = all[request];
    if (!answer) {
      return Promise.reject(new Error(`Unexpected request: ${request}`));
    }
    const [status, body] = answer;
    return Promise.resolve(
      status === 204 ? new Response(null, { status }) : Response.json(body, { status }),
    );
  });
}

export function wasSent(request: string): boolean {
  return fetchMock.mock.calls.some(([url, { method }]) => `${method ?? 'GET'} ${url}` === request);
}

export const PULL_REQUEST: PullRequest = {
  id: '1',
  projectId: '4',
  repository: 'student/food',
  number: 7,
  title: 'Fix the coupon',
  author: 'student',
  status: 'ready',
  isOpen: true,
  updatedAt: '2026-12-27T10:00:00Z',
  error: null,
  beforeSha: 'a'.repeat(40),
  afterSha: 'b'.repeat(40),
  beforeNote: null,
  beforeUrl: 'http://before.spawnr.localhost:8090',
  afterUrl: 'http://after.spawnr.localhost:8090',
  job: null,
};

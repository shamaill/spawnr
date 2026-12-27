import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PullRequest } from './api';
import { App } from './App';
import { fetchMock, mockApi, PULL_REQUEST, wasSent } from './test-api';

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('scrollTo', vi.fn());
});

afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

function openPullRequest(changes: Partial<PullRequest> = {}, answers = {}): void {
  window.location.hash = '/prs/1';
  mockApi({ 'GET /api/prs/1': [200, { ...PULL_REQUEST, ...changes }], ...answers });
  render(<App />);
}

describe('login', () => {
  it('shows one button to somebody who is not signed in', async () => {
    mockApi({ 'GET /api/me': [401, { message: 'Please sign in.' }] });
    render(<App />);

    const link = await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(link.getAttribute('href')).toBe('/api/auth/github');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says when a login was not finished', async () => {
    window.location.hash = '/login-failed';
    mockApi({ 'GET /api/me': [401, {}] });
    render(<App />);
    expect((await screen.findByRole('alert')).textContent).toContain('was not finished');
  });

  it('signs out', async () => {
    mockApi({ 'GET /api/projects': [200, []], 'POST /api/auth/logout': [204] });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
  });

  it('returns to the login when the session ends', async () => {
    openPullRequest({}, { 'GET /api/prs/1': [401, { message: 'Please sign in.' }] });
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
  });

  it('says when the API does not run', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<App />);
    expect((await screen.findByRole('alert')).textContent).toContain('API does not answer');
  });
});

describe('projects', () => {
  it('lists projects and explains why one could not be added', async () => {
    mockApi({
      'GET /api/projects': [200, [{ id: '4', repository: 'student/food' }]],
      'POST /api/projects': [404, { message: 'Install it: https://github.com/apps/x' }],
    });
    render(<App />);

    const project = await screen.findByRole('link', { name: 'student/food' });
    expect(project.getAttribute('href')).toBe('#/projects/4');
    fireEvent.change(screen.getByLabelText('Add a repository'), { target: { value: 'a/b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const link = await screen.findByRole('link', { name: 'https://github.com/apps/x' });
    expect(link.getAttribute('href')).toBe('https://github.com/apps/x');
  });

  it('lists the PRs with number, title, author, status and time', async () => {
    window.location.hash = '/projects/4';
    mockApi({
      'GET /api/projects/4/prs': [
        200,
        { id: '4', repository: 'student/food', pullRequests: [PULL_REQUEST] },
      ],
    });
    render(<App />);

    const link = await screen.findByRole('link', { name: /#7 Fix the coupon/ });
    expect(link.getAttribute('href')).toBe('#/prs/1');
    expect(link.textContent).toMatch(/by student, updated 27 Dec 2026.*Ready/);
  });
});

describe('PR page', () => {
  it('shows Before on the left and After on the right, each with its own link', async () => {
    openPullRequest();

    await screen.findByRole('heading', { name: '#7 Fix the coupon' });
    const frames = screen.getAllByTitle(/^(Before|After): the app/);
    expect(frames.map((frame) => frame.getAttribute('src'))).toEqual([
      PULL_REQUEST.beforeUrl,
      PULL_REQUEST.afterUrl,
    ]);
    const links = screen.getAllByRole('link', { name: 'Open in new tab' });
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      PULL_REQUEST.beforeUrl,
      PULL_REQUEST.afterUrl,
    ]);
    expect(wasSent('POST /api/prs/1/used')).toBe(true);
  });

  it('keeps both apps open when a tab is chosen on a narrow screen', async () => {
    openPullRequest();
    fireEvent.click(await screen.findByRole('tab', { name: 'After' }));

    expect(screen.getByRole('tab', { name: 'After' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getAllByTitle(/^(Before|After): the app/)).toHaveLength(2);
  });

  it.each([
    ['waiting', 'Waiting for a free place'],
    ['building', 'GitHub is building the new version'],
    ['starting', 'Starting both copies'],
    ['failed', 'The copies could not be started'],
    ['deleted', 'Both copies are deleted'],
  ] as const)('has a clear screen for %s', async (status, title) => {
    openPullRequest({ status }, { 'GET /api/prs/1/logs': [200, []] });
    await screen.findByRole('heading', { name: title });
    expect(screen.queryByTitle(/the app/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/correct|wrong|passed|safe to merge/i);
  });

  it('shows the error, a link to the build and the logs', async () => {
    const build = 'https://github.com/student/food/actions/runs/5';
    openPullRequest(
      { status: 'failed', error: `The build ended with "failure": ${build}` },
      { 'GET /api/prs/1/logs': [200, [{ copy: 'after', service: 'backend', text: 'line 1' }]] },
    );
    expect((await screen.findByRole('link', { name: build })).getAttribute('href')).toBe(build);
    await screen.findByText('Log of backend in After');
    screen.getByText('line 1');
  });

  it('starts deleted copies again', async () => {
    openPullRequest({ status: 'deleted' }, { 'POST /api/prs/1/restart': [202, {}] });
    fireEvent.click(await screen.findByRole('button', { name: 'Start again' }));
    await vi.waitFor(() => {
      expect(wasSent('POST /api/prs/1/restart')).toBe(true);
    });
  });

  it('does not offer to start the copies of a closed PR', async () => {
    openPullRequest({ status: 'deleted', isOpen: false });
    await screen.findByText(/closed on GitHub/);
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
  });

  it('shows that a reset runs instead of the old apps', async () => {
    openPullRequest({ job: { type: 'reset', status: 'queued', error: null } });
    await screen.findByRole('heading', { name: 'Restoring the test data' });
    expect(screen.queryByTitle(/the app/)).toBeNull();
  });

  it('shows which commit Before uses when it is not the exact one', async () => {
    openPullRequest({ beforeNote: 'Before shows abc instead.' });
    await screen.findByText('Before shows abc instead.');
  });
});

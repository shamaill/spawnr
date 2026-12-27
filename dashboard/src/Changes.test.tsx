import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Job } from './api';
import type { Comparison } from './comparison';
import { Changes } from './components/Changes';
import { fetchMock, mockApi, PULL_REQUEST } from './test-api';

const NOTHING: Comparison = { structure: [], tables: [], skipped: [] };
const scrollIntoView = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  // jsdom cannot scroll.
  scrollIntoView.mockClear();
  Element.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

function show(result: Partial<Comparison> | null, job: Job | null = null) {
  const comparison = result && {
    result: { ...NOTHING, ...result },
    createdAt: '2026-12-27T10:00:00Z',
  };
  mockApi({ 'GET /api/prs/1/changes': [200, { comparison }] });
  const start = vi.fn();
  const view = render(
    <Changes pullRequest={{ ...PULL_REQUEST, job }} isBusy={false} start={start} />,
  );
  return { start, view };
}

/** The text of all cells, row by row. */
function readCells(table: HTMLElement): string[][] {
  return within(table)
    .getAllByRole('row')
    .map((row) => [...row.children].map((cell) => cell.textContent));
}

it('shows the coupon example with both values next to each other', async () => {
  show({
    tables: [
      {
        name: 'orders',
        truncated: false,
        rows: [
          {
            key: { id: '1' },
            change: 'changed',
            columns: {
              discount: { before: '0', after: '100' },
              total: { before: '1000', after: '900' },
            },
          },
        ],
      },
    ],
  });

  const table = await screen.findByRole('table', {
    name: 'Row with id 1: different values',
  });
  expect(readCells(table)).toEqual([
    ['Column', 'Before', 'After'],
    ['discount', '0', '100'],
    ['total', '1000', '900'],
  ]);
});

it('tells NULL, an empty text and a missing row apart, in words', async () => {
  show({
    tables: [
      {
        name: 'orders',
        truncated: true,
        rows: [
          {
            key: { id: '1' },
            change: 'changed',
            columns: { note: { before: null, after: '' } },
          },
          {
            key: { id: '2' },
            change: 'only_after',
            columns: { note: { after: 'x' } },
          },
        ],
      },
    ],
  });

  const [first, second] = await screen.findAllByRole('table');
  expect(first && readCells(first)[1]).toEqual(['note', 'NULL', 'empty text']);
  expect(second && readCells(second)[1]).toEqual(['note', 'no row', 'x']);
  screen.getByText(/exists only in After/);
  screen.getByText('There are more differences. Only the first 2 are shown.');
});

it('explains changes of the structure and skipped tables', async () => {
  show({
    structure: [
      { table: 'orders', column: 'coupon_id', change: 'added' },
      { table: 'reviews', column: null, change: 'removed' },
      {
        table: 'orders',
        column: 'total',
        change: 'changed',
        before: 'integer',
        after: 'text',
      },
    ],
    skipped: [{ table: 'events', reason: 'no primary key' }],
  });

  const items = await screen.findAllByRole('listitem');
  expect(items.map((item) => item.textContent)).toEqual([
    'Column orders.coupon_id exists only in After',
    'Table reviews exists only in Before',
    'Column orders.total is integer in Before and text in After',
  ]);
  screen.getByText('Not compared: table events (no primary key)');
});

it('says when there are no differences, without judging the code', async () => {
  show({});
  await screen.findByText('No differences found.');
  expect(document.body.textContent).not.toMatch(/correct|wrong|passed|safe to merge/i);
});

it('starts a comparison and a reset', async () => {
  const { start } = show(null);
  await screen.findByText('Use both apps, then choose Compare now.');
  fireEvent.click(screen.getByRole('button', { name: 'Compare now' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reset data' }));
  expect(start).toHaveBeenCalledTimes(2);
});

it('loads the new result when the comparison has finished, and scrolls to it', async () => {
  const { view } = show(null);
  const showJob = (job: Job) => {
    view.rerender(
      <Changes pullRequest={{ ...PULL_REQUEST, job }} isBusy={false} start={vi.fn()} />,
    );
  };
  await screen.findByText('Use both apps, then choose Compare now.');
  fireEvent.click(screen.getByRole('button', { name: 'Compare now' }));
  fetchMock.mockClear();

  showJob({ type: 'compare', status: 'running', error: null });
  const button = screen.getByRole('button', { name: 'Comparing...' });
  expect(button.hasAttribute('disabled')).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(scrollIntoView).not.toHaveBeenCalled();

  const comparison = { result: NOTHING, createdAt: '2026-12-27T10:00:00Z' };
  mockApi({ 'GET /api/prs/1/changes': [200, { comparison }] });
  showJob({ type: 'compare', status: 'succeeded', error: null });
  await screen.findByText('No differences found.');
  expect(scrollIntoView).toHaveBeenCalledOnce();
});

it('shows why a comparison did not finish', async () => {
  show(null, {
    type: 'compare',
    status: 'failed',
    error: 'There is no running database.',
  });
  expect((await screen.findByRole('alert')).textContent).toBe(
    'The comparison did not finish. There is no running database.',
  );
});

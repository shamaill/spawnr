import type { Pool } from 'pg';
import { type Action, startAction } from '../dashboard/actions.js';

export interface DemoCopy {
  id: string;
  status: string;
  beforeUrl: string | null;
  afterUrl: string | null;
}

interface DemoState extends DemoCopy {
  isOpen: boolean;
  error: string | null;
  hasActiveJob: boolean;
  /** Why the newest job failed, if it did. */
  jobError: string | null;
}

export interface DemoOptions {
  pool: Pool;
  repository: string;
  number: number;
  /** true if both apps run and reach their databases. */
  doCopiesRun: (copy: DemoCopy) => Promise<boolean>;
  /** true if both databases have their tables. */
  haveCopiesData: (copy: DemoCopy) => Promise<boolean>;
  pause: (milliseconds: number) => Promise<void>;
  say: (text: string) => void;
}

const PAUSE = 2000;
/** Enough for copies that must be deleted and started again. */
const LONGEST_WAIT = 10 * 60_000;
/** After a restart of the cluster, the apps need a moment before they answer. */
const LONGEST_START = 2 * 60_000;

/**
 * Makes sure that both copies of the demo PR run, and with `isReset` that they have
 * fresh test data. It only adds the same jobs as the buttons on the PR page.
 */
export async function prepareDemo(options: DemoOptions, isReset: boolean): Promise<DemoCopy> {
  const { say } = options;
  const state = await waitUntilIdle(options);
  if (!state.isOpen) {
    throw new Error('The demo PR is closed on GitHub. Reopen it there first.');
  }
  if (state.status !== 'ready') {
    say('Starting both copies. This takes about a minute.');
    return run(options, state.id, 'restart', 'ready');
  }
  say('Checking both copies.');
  if (!(await waitUntilTheyRun(options, state))) {
    say('They do not run. Starting them again takes about two minutes.');
    await run(options, state.id, 'delete', 'deleted');
    return run(options, state.id, 'restart', 'ready');
  }
  // Kubernetes can replace the pods when the cluster was stopped. The databases
  // are temporary, so they are empty then, although the PR still has the status "ready".
  if (isReset || !(await options.haveCopiesData(state))) {
    say('Restoring the test data. This takes about a minute.');
    return run(options, state.id, 'reset', 'ready');
  }
  return state;
}

async function run(
  options: DemoOptions,
  id: string,
  action: Action,
  wanted: string,
): Promise<DemoCopy> {
  const problem = await startAction(options.pool, id, action);
  if (problem) {
    throw new Error(problem);
  }
  const state = await waitUntilIdle(options);
  if (state.status !== wanted || state.jobError) {
    const reason = state.jobError ?? state.error ?? `The status is "${state.status}".`;
    throw new Error(`The demo is not ready. ${reason}`);
  }
  return state;
}

async function waitUntilIdle(options: DemoOptions): Promise<DemoState> {
  for (let waited = 0; waited < LONGEST_WAIT; waited += PAUSE) {
    const state = await readState(options);
    if (!state.hasActiveJob) {
      return state;
    }
    await options.pause(PAUSE);
  }
  throw new Error('This takes too long. Look at the messages of the worker.');
}

async function waitUntilTheyRun(options: DemoOptions, copy: DemoCopy): Promise<boolean> {
  for (let waited = 0; waited < LONGEST_START; waited += PAUSE) {
    if (await options.doCopiesRun(copy)) {
      return true;
    }
    await options.pause(PAUSE);
  }
  return false;
}

async function readState({ pool, repository, number }: DemoOptions): Promise<DemoState> {
  const result = await pool.query<DemoState>(
    `SELECT pr.id, pr.status, pr.is_open AS "isOpen", pr.error,
            pr.before_url AS "beforeUrl", pr.after_url AS "afterUrl",
            EXISTS (
              SELECT FROM jobs WHERE pull_request_id = pr.id AND status IN ('queued', 'running')
            ) AS "hasActiveJob",
            (
              SELECT CASE WHEN status = 'failed' THEN error END
              FROM jobs WHERE pull_request_id = pr.id ORDER BY id DESC LIMIT 1
            ) AS "jobError"
     FROM pull_requests pr JOIN projects ON projects.id = pr.project_id
     WHERE lower(projects.repo_full_name) = lower($1) AND pr.number = $2`,
    [repository, number],
  );
  const state = result.rows[0];
  if (!state) {
    throw new Error(`Spawnr does not know PR ${String(number)} of ${repository}.`);
  }
  return state;
}

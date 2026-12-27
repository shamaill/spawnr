import type { ReactNode } from 'react';
import type { PullRequest } from '../api';

const BUILDING = {
  title: 'GitHub is building the new version',
  text: 'Both copies start when the build has finished. If this does not change for a long time, check whether the PR has merge conflicts. GitHub does not build it until they are resolved.',
};
const WAITING = {
  title: 'Waiting for a free place',
  text: 'The new version is built. Both copies start soon. At most 3 PRs run at the same time. If all places are taken, this one starts when another PR is closed or its copies are deleted.',
};
const STARTING = {
  title: 'Starting both copies',
  text: 'This usually takes about one minute.',
};
const RESETTING = {
  title: 'Restoring the test data',
  text: 'Both copies get the same fresh data again. This usually takes about half a minute.',
};
const DELETING = { title: 'Deleting both copies', text: 'This usually takes less than a minute.' };

/** What the worker is busy with, or null when the copies can be used. */
export function describeProgress({
  status,
  job,
}: PullRequest): { title: string; text: string } | null {
  const isJobActive = job?.status === 'queued' || job?.status === 'running';
  if (isJobActive && job.type === 'delete') {
    return DELETING;
  }
  if (isJobActive && job.type === 'reset') {
    return RESETTING;
  }
  switch (status) {
    case 'building':
      return BUILDING;
    case 'waiting':
      return WAITING;
    case 'starting':
      return STARTING;
    default:
      return null;
  }
}

export function StatusScreen({
  title,
  isBusy = false,
  children,
}: {
  title: string;
  isBusy?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      role={isBusy ? 'status' : undefined}
      className="rounded-xl border-2 border-slate-300 bg-white p-8 sm:p-12"
    >
      <h2 className="flex items-center gap-4 text-3xl font-bold">
        {isBusy && (
          <span
            aria-hidden="true"
            className="size-8 shrink-0 animate-spin rounded-full border-4 border-slate-300 border-t-slate-900"
          />
        )}
        {title}
      </h2>
      <div className="mt-4 max-w-4xl space-y-5 text-xl">{children}</div>
    </section>
  );
}

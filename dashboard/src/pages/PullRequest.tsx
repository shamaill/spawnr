import { useEffect } from 'react';
import {
  deleteCopies,
  getPullRequest,
  type PullRequest,
  restart,
  saveUse,
} from '../api';
import { Button, ErrorText, Loading, StatusLabel } from '../components/basics';
import { Changes } from '../components/Changes';
import { Copies } from '../components/Copies';
import { Failure } from '../components/Failure';
import { describeProgress, StatusScreen } from '../components/StatusScreen';
import { useAction, usePolling } from '../hooks';

const ONE_MINUTE = 60_000;

export function PullRequestPage({ id }: { id: string }) {
  const { data: pullRequest, error, reload } = usePolling(() => getPullRequest(id), getDelay);
  const { isBusy, error: actionError, run } = useAction();

  /** Adds a job and shows the new state at once. */
  const start = (action: (id: string) => Promise<void>) => {
    run(async () => {
      await action(id);
      await reload();
    });
  };

  if (!pullRequest) {
    return error ? <ErrorText>{error}</ErrorText> : <Loading />;
  }
  return (
    <>
      <Heading pullRequest={pullRequest} />
      {error && <ErrorText>{error} Trying again.</ErrorText>}
      {actionError && <ErrorText>{actionError}</ErrorText>}
      <Content pullRequest={pullRequest} isBusy={isBusy} start={start} />
    </>
  );
}

/** Every 3 seconds while something is running. Otherwise only to notice new commits. */
function getDelay(pullRequest: PullRequest): number {
  const { job } = pullRequest;
  const isJobActive = job?.status === 'queued' || job?.status === 'running';
  return isJobActive || describeProgress(pullRequest) ? 3000 : 15_000;
}

function Heading({ pullRequest }: { pullRequest: PullRequest }) {
  const { repository, number, title, author, status, projectId } = pullRequest;
  return (
    <div className="mb-5">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <h1 className="text-3xl font-bold wrap-anywhere">
          #{number} {title}
        </h1>
        <StatusLabel status={status} />
      </div>
      <p className="mt-1 text-lg text-slate-600">
        <a href={`#/projects/${projectId}`} className="underline">
          {repository}
        </a>
        , by {author},{' '}
        <a
          href={`https://github.com/${repository}/pull/${String(number)}`}
          target="_blank"
          rel="noreferrer"
          className="underline"
        >
          open on GitHub
        </a>
      </p>
    </div>
  );
}

interface ContentProps {
  pullRequest: PullRequest;
  isBusy: boolean;
  start: (action: (id: string) => Promise<void>) => void;
}

function Content({ pullRequest, isBusy, start }: ContentProps) {
  const progress = describeProgress(pullRequest);
  if (progress) {
    return (
      <StatusScreen title={progress.title} isBusy>
        <p>{progress.text}</p>
      </StatusScreen>
    );
  }

  const startAgain = pullRequest.isOpen && (
    <Button
      disabled={isBusy}
      onClick={() => {
        start(restart);
      }}
    >
      Start again
    </Button>
  );
  if (pullRequest.status === 'failed') {
    return (
      <StatusScreen title="The copies could not be started">
        <Failure pullRequest={pullRequest} />
        {startAgain}
      </StatusScreen>
    );
  }
  if (pullRequest.status === 'deleted') {
    return (
      <StatusScreen title="Both copies are deleted">
        <p>
          {pullRequest.isOpen
            ? 'You can start them again with fresh test data.'
            : 'This PR is closed on GitHub, so there is nothing more to compare.'}
        </p>
        {startAgain}
      </StatusScreen>
    );
  }
  return <Ready pullRequest={pullRequest} isBusy={isBusy} start={start} />;
}

function Ready({ pullRequest, isBusy, start }: ContentProps) {
  useEffect(() => {
    const save = () => {
      saveUse(pullRequest.id).catch((reason: unknown) => {
        // Not shown on the page, because the reviewer cannot do anything about it.
        console.warn('The time of the last use was not saved:', reason);
      });
    };
    save();
    const timer = setInterval(save, ONE_MINUTE);
    return () => {
      clearInterval(timer);
    };
  }, [pullRequest.id]);

  return (
    <div className="space-y-8">
      {pullRequest.beforeNote && <ErrorText>{pullRequest.beforeNote}</ErrorText>}
      <Copies pullRequest={pullRequest} />
      <Changes pullRequest={pullRequest} isBusy={isBusy} start={start} />
      <p>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => {
            if (window.confirm('Delete both copies? You can start them again later.')) {
              start(deleteCopies);
            }
          }}
          className="cursor-pointer text-slate-600 underline"
        >
          Delete both copies
        </button>
      </p>
    </div>
  );
}

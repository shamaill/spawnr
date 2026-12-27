import { listPullRequests } from '../api';
import { ErrorText, Loading, StatusLabel } from '../components/basics';
import { usePolling } from '../hooks';

const BUSY = ['waiting', 'building', 'starting'];

export function PullRequestsPage({ projectId }: { projectId: string }) {
  const { data: project, error } = usePolling(
    () => listPullRequests(projectId),
    ({ pullRequests }) => (pullRequests.some(({ status }) => BUSY.includes(status)) ? 3000 : 15_000),
  );

  return (
    <div className="mx-auto max-w-6xl">
      <p className="mb-2">
        <a href="#/" className="font-semibold underline">
          All projects
        </a>
      </p>
      {error && <ErrorText>{error}</ErrorText>}
      {!project && !error && <Loading />}
      {project && (
        <>
          <h1 className="mb-6 text-4xl font-bold wrap-anywhere">{project.repository}</h1>
          {project.pullRequests.length === 0 && (
            <p className="text-xl">
              There are no pull requests yet. Open one on GitHub and it appears here.
            </p>
          )}
          <ul className="space-y-3">
            {project.pullRequests.map((pullRequest) => (
              <li key={pullRequest.id}>
                <a
                  href={`#/prs/${pullRequest.id}`}
                  className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border-2 border-slate-300 bg-white p-5 hover:border-slate-900"
                >
                  <span className="min-w-0 flex-1 basis-80">
                    <span className="block text-2xl font-semibold wrap-anywhere">
                      #{pullRequest.number} {pullRequest.title}
                    </span>
                    <span className="mt-1 block text-lg text-slate-600">
                      by {pullRequest.author}, updated {formatTime(pullRequest.updatedAt)}
                      {!pullRequest.isOpen && ', closed on GitHub'}
                    </span>
                  </span>
                  <StatusLabel status={pullRequest.status} />
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function formatTime(time: string): string {
  return new Date(time).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

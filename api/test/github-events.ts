// Shortened events with the same form as the real ones from GitHub.

export const REPOSITORY = 'student/food-delivery-demo';
export const FIRST_COMMIT = 'a'.repeat(40);
export const SECOND_COMMIT = 'b'.repeat(40);

interface PullRequestOptions {
  number?: number;
  commit?: string;
  title?: string;
  headRepository?: { id: number; full_name: string } | null;
}

export function pullRequestEvent(action: string, options: PullRequestOptions = {}) {
  const repository = { id: 10, full_name: REPOSITORY };
  const { number = 1, commit = FIRST_COMMIT, title = 'Fix the coupon' } = options;
  const head = options.headRepository === undefined ? repository : options.headRepository;
  return {
    action,
    repository,
    installation: { id: 77 },
    pull_request: {
      number,
      title,
      user: { login: 'student' },
      head: { sha: commit, repo: head },
      base: { sha: 'c'.repeat(40), repo: repository },
    },
  };
}

export function buildEvent(conclusion: string, options: { commit?: string; run?: object } = {}) {
  return {
    action: 'completed',
    repository: { id: 10, full_name: REPOSITORY },
    installation: { id: 77 },
    workflow_run: {
      path: '.github/workflows/spawnr-build.yml',
      event: 'pull_request',
      head_sha: options.commit ?? FIRST_COMMIT,
      conclusion,
      html_url: 'https://github.com/student/food-delivery-demo/actions/runs/5',
      ...options.run,
    },
  };
}

import { useEffect, useState } from 'react';
import { ApiError, errorMessage, getUser, SIGNED_OUT, signOut, type User } from './api';
import { ErrorText, Loading } from './components/basics';
import { useAction, useHashPath } from './hooks';
import { LoginPage } from './pages/Login';
import { ProjectsPage } from './pages/Projects';
import { PullRequestPage } from './pages/PullRequest';
import { PullRequestsPage } from './pages/PullRequests';

export function App() {
  const path = useHashPath();
  // undefined: not known yet. null: nobody is signed in.
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const forgetUser = () => {
      setUser(null);
    };
    window.addEventListener(SIGNED_OUT, forgetUser);
    getUser().then(setUser, (reason: unknown) => {
      // 401 only means that nobody is signed in. SIGNED_OUT already handles it.
      if (!(reason instanceof ApiError && reason.status === 401)) {
        setError(errorMessage(reason));
      }
    });
    return () => {
      window.removeEventListener(SIGNED_OUT, forgetUser);
    };
  }, []);

  if (user === null) {
    return <LoginPage hasFailed={path === '/login-failed'} />;
  }
  return (
    <>
      <Header user={user} />
      <main className="px-6 py-6">
        {error && <ErrorText>{error} Reload the page to try again.</ErrorText>}
        {!error && !user && <Loading />}
        {user && <Page path={path} />}
      </main>
    </>
  );
}

function Header({ user }: { user: User | undefined }) {
  const { isBusy, error, run } = useAction();
  return (
    <header className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b-2 border-slate-300 bg-white px-6 py-3">
      <a href="#/" className="mr-auto text-2xl font-bold">
        Spawnr
      </a>
      {error && <span role="alert">{error}</span>}
      {user && (
        <>
          <span>{user.username}</span>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              run(async () => {
                await signOut();
                window.dispatchEvent(new Event(SIGNED_OUT));
              });
            }}
            className="cursor-pointer font-semibold underline"
          >
            Sign out
          </button>
        </>
      )}
    </header>
  );
}

function Page({ path }: { path: string }) {
  // The keys make React start fresh when the address shows another project or PR.
  const [, kind, id] = /^\/(projects|prs)\/(\d+)$/.exec(path) ?? [];
  if (kind === 'projects' && id) {
    return <PullRequestsPage key={id} projectId={id} />;
  }
  if (kind === 'prs' && id) {
    return <PullRequestPage key={id} id={id} />;
  }
  if (path === '/' || path === '/login-failed') {
    return <ProjectsPage />;
  }
  return <ErrorText>This page does not exist.</ErrorText>;
}

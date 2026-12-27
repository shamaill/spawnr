import { ErrorText } from '../components/basics';

export function LoginPage({ hasFailed }: { hasFailed: boolean }) {
  return (
    <main className="mx-auto max-w-3xl px-6 py-24 text-center">
      <h1 className="text-6xl font-bold">Spawnr</h1>
      <p className="mt-5 text-2xl">See a pull request before and after, side by side.</p>
      {hasFailed && <ErrorText>The login was not finished. Please try again.</ErrorText>}
      <a
        href="/api/auth/github"
        className="mt-10 inline-block rounded-lg bg-slate-900 px-8 py-4 text-xl font-semibold text-white hover:bg-slate-700"
      >
        Sign in with GitHub
      </a>
    </main>
  );
}

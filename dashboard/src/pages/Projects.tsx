import { useState } from 'react';
import { addProject, listProjects } from '../api';
import { Button, ErrorText, Loading, TextWithLinks } from '../components/basics';
import { useAction, usePolling } from '../hooks';

const ONE_MINUTE = 60_000;

export function ProjectsPage() {
  const { data: projects, error, reload } = usePolling(listProjects, () => ONE_MINUTE);
  const [name, setName] = useState('');
  const { isBusy, error: addError, run } = useAction();

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="mb-6 text-4xl font-bold">Projects</h1>
      {error && <ErrorText>{error}</ErrorText>}
      {!projects && !error && <Loading />}
      {projects?.length === 0 && <p className="text-xl">There are no projects yet.</p>}
      <ul className="space-y-3">
        {projects?.map((project) => (
          <li key={project.id}>
            <a
              href={`#/projects/${project.id}`}
              className="block rounded-xl border-2 border-slate-300 bg-white p-5 text-2xl font-semibold wrap-anywhere hover:border-slate-900"
            >
              {project.repository}
            </a>
          </li>
        ))}
      </ul>

      <form
        className="mt-10"
        onSubmit={(event) => {
          event.preventDefault();
          run(async () => {
            await addProject(name);
            setName('');
            await reload();
          });
        }}
      >
        <label htmlFor="repository" className="mb-2 block text-xl font-semibold">
          Add a repository
        </label>
        <div className="flex gap-3">
          <input
            id="repository"
            value={name}
            placeholder="owner/name"
            autoComplete="off"
            onChange={(event) => {
              setName(event.target.value);
            }}
            className="w-full min-w-0 rounded-lg border-2 border-slate-400 bg-white px-4 py-2 text-lg"
          />
          <Button type="submit" disabled={isBusy || name.trim() === ''}>
            Add
          </Button>
        </div>
        {addError && (
          <ErrorText>
            <TextWithLinks text={addError} />
          </ErrorText>
        )}
      </form>
    </div>
  );
}

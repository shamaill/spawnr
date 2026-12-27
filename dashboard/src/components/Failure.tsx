import { useEffect, useState } from 'react';
import { errorMessage, getLogs, type Log, type PullRequest } from '../api';
import { TextWithLinks } from './basics';
import { SIDES } from './sides';

export function Failure({ pullRequest }: { pullRequest: PullRequest }) {
  const [logs, setLogs] = useState<Log[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    getLogs(pullRequest.id).then(setLogs, (reason: unknown) => {
      setProblem(errorMessage(reason));
    });
  }, [pullRequest.id, pullRequest.updatedAt]);

  return (
    <>
      <p className="wrap-anywhere whitespace-pre-wrap">
        <TextWithLinks text={pullRequest.error ?? 'There is no error message.'} />
      </p>
      {problem && <p>The logs could not be loaded: {problem}</p>}
      {logs.map((log) => (
        <details key={`${log.copy} ${log.service}`} className="rounded-lg border-2 border-slate-300">
          <summary className="cursor-pointer px-4 py-2 font-semibold">
            Log of {log.service} in {SIDES[log.copy].name}
          </summary>
          <pre className="max-h-96 overflow-auto border-t-2 border-slate-300 p-4 text-sm whitespace-pre-wrap">
            {log.text || 'This log is empty.'}
          </pre>
        </details>
      ))}
    </>
  );
}

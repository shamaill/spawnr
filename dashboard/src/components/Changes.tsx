import { useEffect, useRef, useState } from 'react';
import {
  compare,
  errorMessage,
  getChanges,
  type PullRequest,
  reset,
  type SavedComparison,
} from '../api';
import type { Comparison, RowChange, StructureChange, TableChanges } from '../comparison';
import { Button, ErrorText } from './basics';
import { SideLabel, type Side } from './sides';

interface ChangesProps {
  pullRequest: PullRequest;
  isBusy: boolean;
  start: (action: (id: string) => Promise<void>) => void;
}

export function Changes({ pullRequest, isBusy, start }: ChangesProps) {
  const { id, job } = pullRequest;
  const section = useRef<HTMLElement>(null);
  const scrollToResult = useRef(false);
  const [saved, setSaved] = useState<SavedComparison | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const comparison = job?.type === 'compare' ? job : null;
  const isComparing = comparison?.status === 'queued' || comparison?.status === 'running';

  // Runs when the page opens, and again each time a comparison has finished.
  useEffect(() => {
    if (isComparing) {
      return;
    }
    getChanges(id).then(
      (answer) => {
        setSaved(answer.comparison);
        setProblem(null);
      },
      (reason: unknown) => {
        setProblem(errorMessage(reason));
      },
    );
  }, [id, isComparing]);

  // Not already on the click: the page is still too short to scroll far enough then.
  useEffect(() => {
    if (scrollToResult.current) {
      scrollToResult.current = false;
      section.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [saved]);

  return (
    <section ref={section} aria-labelledby="changes" className="scroll-mt-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="changes" className="mr-auto text-3xl font-bold">
          Database changes
        </h2>
        <Button
          disabled={isBusy || isComparing}
          onClick={() => {
            scrollToResult.current = true;
            start(compare);
          }}
        >
          {isComparing ? 'Comparing...' : 'Compare now'}
        </Button>
        <Button
          kind="quiet"
          disabled={isBusy || isComparing}
          onClick={() => {
            start(reset);
          }}
        >
          Reset data
        </Button>
      </div>
      <p className="mt-2 text-lg text-slate-700">
        Tip: do the same actions in the same order in both apps. Rows are matched by their ID.
      </p>
      {problem && <ErrorText>The saved comparison could not be loaded. {problem}</ErrorText>}
      {comparison?.error && comparison.status !== 'succeeded' && (
        <ErrorText>
          The comparison did not finish. {isComparing && 'Trying again. '}
          {comparison.error}
        </ErrorText>
      )}
      <div aria-live="polite" className={`mt-5 ${isComparing ? 'opacity-50' : ''}`}>
        {saved ? (
          <Result result={saved.result} time={saved.createdAt} />
        ) : (
          <p className="rounded-xl border-2 border-dashed border-slate-400 p-8 text-xl">
            Use both apps, then choose Compare now.
          </p>
        )}
      </div>
    </section>
  );
}

function Result({ result, time }: { result: Comparison; time: string }) {
  const { tables, structure, skipped } = result;
  return (
    <div className="space-y-5">
      <p className="text-lg text-slate-700">
        Compared at {new Date(time).toLocaleTimeString('en-GB')}. Compare again after new actions.
      </p>
      {tables.length === 0 && structure.length === 0 && (
        <p className="rounded-xl border-2 border-slate-300 bg-white p-8 text-2xl font-semibold">
          No differences found.
        </p>
      )}
      {tables.map((table) => (
        <TableCard key={table.name} table={table} />
      ))}
      {structure.length > 0 && <StructureCard changes={structure} />}
      {skipped.length > 0 && (
        <p className="text-lg">
          Not compared:{' '}
          {skipped.map(({ table, reason }) => `table ${table} (${reason})`).join(', ')}
        </p>
      )}
    </div>
  );
}

function TableCard({ table }: { table: TableChanges }) {
  return (
    <article className="rounded-xl border-2 border-slate-300 bg-white p-6">
      <h3 className="text-2xl">
        Table <strong className="font-mono">{table.name}</strong>
      </h3>
      {table.rows.map((row) => (
        <RowTable key={JSON.stringify(row.key)} row={row} />
      ))}
      {table.truncated && (
        <p className="mt-4 text-lg font-semibold">
          There are more differences. Only the first {table.rows.length} are shown.
        </p>
      )}
    </article>
  );
}

const ROW_CHANGE: Record<RowChange['change'], string> = {
  changed: 'different values',
  only_before: 'exists only in Before',
  only_after: 'exists only in After',
};

function RowTable({ row }: { row: RowChange }) {
  const key = Object.entries(row.key)
    .map(([name, value]) => `${name} ${value}`)
    .join(', ');
  return (
    <table className="mt-4 w-full table-fixed text-left">
      <caption className="mb-2 text-left text-xl">
        Row with <strong>{key}</strong>: {ROW_CHANGE[row.change]}
      </caption>
      <thead>
        <tr className="border-b-2 border-slate-300 text-lg">
          <th scope="col" className="w-1/4 py-2 font-semibold">
            Column
          </th>
          <th scope="col" className="p-2">
            <SideLabel side="before" />
          </th>
          <th scope="col" className="p-2">
            <SideLabel side="after" />
          </th>
        </tr>
      </thead>
      <tbody>
        {Object.entries(row.columns).map(([name, values]) => (
          <tr key={name} className="border-b border-slate-200 align-top">
            <th scope="row" className="py-3 pr-2 font-mono text-xl font-semibold wrap-anywhere">
              {name}
            </th>
            <Value side="before" value={values.before} />
            <Value side="after" value={values.after} />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const VALUE_LOOK: Record<Side, string> = {
  before: 'bg-sky-50',
  after: 'bg-violet-50',
};

/** NULL, an empty text and a missing row look alike in a table, so words tell them apart. */
function Value({ side, value }: { side: Side; value: string | null | undefined }) {
  const special = value === undefined ? 'no row' : value === null ? 'NULL' : 'empty text';
  return (
    <td className={`p-3 wrap-anywhere ${VALUE_LOOK[side]}`}>
      {value ? (
        <span className="font-mono text-3xl font-bold whitespace-pre-wrap">{value}</span>
      ) : (
        <em className="text-xl text-slate-700">{special}</em>
      )}
    </td>
  );
}

function StructureCard({ changes }: { changes: StructureChange[] }) {
  return (
    <article className="rounded-xl border-2 border-slate-300 bg-white p-6">
      <h3 className="text-2xl">Structure</h3>
      <ul className="mt-3 space-y-2 text-xl">
        {changes.map((change) => (
          <li key={`${change.table} ${change.column ?? ''}`} className="wrap-anywhere">
            {change.column === null ? 'Table ' : 'Column '}
            <strong className="font-mono">
              {change.column === null ? change.table : `${change.table}.${change.column}`}
            </strong>{' '}
            {describeStructure(change)}
          </li>
        ))}
      </ul>
    </article>
  );
}

function describeStructure({ change, before = '', after = '' }: StructureChange): string {
  switch (change) {
    case 'added':
      return 'exists only in After';
    case 'removed':
      return 'exists only in Before';
    case 'changed':
      return `is ${before} in Before and ${after} in After`;
  }
}

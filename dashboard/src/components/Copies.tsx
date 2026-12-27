import { useState } from 'react';
import type { PullRequest } from '../api';
import { SideLabel, type Side, SIDES } from './sides';

/** Both apps next to each other. On a narrow screen, tabs show one at a time. */
export function Copies({ pullRequest }: { pullRequest: PullRequest }) {
  const [selected, setSelected] = useState<Side>('before');

  return (
    <section aria-label="Both versions of the app">
      <div role="tablist" aria-label="Version" className="mb-3 flex gap-2 lg:hidden">
        {(['before', 'after'] as const).map((side) => (
          <button
            key={side}
            type="button"
            role="tab"
            aria-selected={selected === side}
            onClick={() => {
              setSelected(side);
            }}
            className={`flex-1 cursor-pointer rounded-lg border-2 py-2 text-lg font-bold ${SIDES[side].frame} ${selected === side ? SIDES[side].label : 'bg-white'}`}
          >
            {SIDES[side].name}
          </button>
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <CopyFrame
          side="before"
          url={pullRequest.beforeUrl}
          commit={pullRequest.beforeSha}
          isSelected={selected === 'before'}
        />
        <CopyFrame
          side="after"
          url={pullRequest.afterUrl}
          commit={pullRequest.afterSha}
          isSelected={selected === 'after'}
        />
      </div>
    </section>
  );
}

interface CopyFrameProps {
  side: Side;
  url: string | null;
  commit: string | null;
  isSelected: boolean;
}

function CopyFrame({ side, url, commit, isSelected }: CopyFrameProps) {
  if (url === null) {
    return null;
  }
  // The tab that is not selected is only hidden, so its cart and page stay open.
  return (
    <div className={isSelected ? '' : 'max-lg:hidden'}>
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-2xl">
          <SideLabel side={side} />
        </h2>
        <p className="mr-auto text-lg">
          {SIDES[side].meaning}{' '}
          <code className="text-base text-slate-600">{commit?.slice(0, 7)}</code>
        </p>
        <a href={url} target="_blank" rel="noreferrer" className="font-semibold underline">
          Open in new tab
        </a>
      </div>
      {/* The app runs code from a PR. The sandbox stops it from replacing the whole
          page. "allow-same-origin" gives it its own cookies, not the dashboard's. */}
      <iframe
        src={url}
        title={`${SIDES[side].name}: the app ${SIDES[side].meaning}`}
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox"
        className={`h-[62vh] min-h-96 w-full rounded-lg border-4 bg-white [zoom:1.35] ${SIDES[side].frame}`}
      />
    </div>
  );
}

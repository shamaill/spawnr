import type { ComponentProps, ReactNode } from 'react';
import type { Status } from '../api';

export function Button({
  kind = 'main',
  ...props
}: ComponentProps<'button'> & { kind?: 'main' | 'quiet' }) {
  const look =
    kind === 'main'
      ? 'bg-slate-900 text-white hover:bg-slate-700'
      : 'border-2 border-slate-400 bg-white text-slate-900 hover:border-slate-900';
  return (
    <button
      type="button"
      {...props}
      className={`cursor-pointer rounded-lg px-5 py-2.5 font-semibold disabled:cursor-default disabled:opacity-50 ${look}`}
    />
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="my-4 rounded-lg border-2 border-slate-900 bg-amber-50 p-4 font-medium wrap-anywhere"
    >
      {children}
    </p>
  );
}

export function Loading() {
  return <p className="text-slate-600">Loading...</p>;
}

const STATUS_TEXT: Record<Status, string> = {
  waiting: 'Waiting',
  building: 'Building',
  starting: 'Starting',
  ready: 'Ready',
  failed: 'Failed',
  deleted: 'Deleted',
};

export function StatusLabel({ status }: { status: Status }) {
  const look = status === 'ready' ? 'bg-slate-900 text-white' : 'bg-white text-slate-900';
  return (
    <span className={`rounded-full border-2 border-slate-900 px-3 py-0.5 font-semibold ${look}`}>
      {STATUS_TEXT[status]}
    </span>
  );
}

/** Shows http and https addresses inside a text as links. */
export function TextWithLinks({ text }: { text: string }) {
  return text.split(/(https?:\/\/[^\s"<>]+)/).map((part, index) =>
    // split() puts every matched address at an odd position.
    index % 2 === 1 ? (
      <a key={index} href={part} target="_blank" rel="noreferrer" className="underline">
        {part}
      </a>
    ) : (
      part
    ),
  );
}

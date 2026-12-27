import { useEffect, useRef, useState } from 'react';
import { errorMessage } from './api';

const RETRY_DELAY = 3000;

/** Returns the part of the address after "#", such as "/prs/1". */
export function useHashPath(): string {
  const [path, setPath] = useState(readHashPath);

  useEffect(() => {
    const update = () => {
      setPath(readHashPath());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', update);
    return () => {
      window.removeEventListener('hashchange', update);
    };
  }, []);

  return path;
}

function readHashPath(): string {
  return window.location.hash.slice(1) || '/';
}

/**
 * Loads data again and again. `getDelay` decides from the newest data how long to
 * wait. The old data stays on the page when a request fails.
 */
export function usePolling<T>(load: () => Promise<T>, getDelay: (data: T) => number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadNow = useRef<() => Promise<void>>(() => Promise.resolve());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Only the newest request may change the page. An older one can arrive later.
    let newest = 0;

    const run = async () => {
      clearTimeout(timer);
      newest += 1;
      const current = newest;
      let delay = RETRY_DELAY;
      let show: () => void;
      try {
        const next = await load();
        delay = getDelay(next);
        show = () => {
          setData(next);
          setError(null);
        };
      } catch (reason) {
        show = () => {
          setError(errorMessage(reason));
        };
      }
      if (current === newest) {
        show();
        timer = setTimeout(() => void run(), delay);
      }
    };

    loadNow.current = run;
    void run();
    return () => {
      newest = -1;
      clearTimeout(timer);
    };
  }, []);

  return { data, error, reload: () => loadNow.current() };
}

/** Runs one action at a time and keeps its error message for the page. */
export function useAction() {
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = (action: () => Promise<void>) => {
    setIsBusy(true);
    setError(null);
    action()
      .catch((reason: unknown) => {
        setError(errorMessage(reason));
      })
      .finally(() => {
        setIsBusy(false);
      });
  };

  return { isBusy, error, run };
}

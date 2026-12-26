/** An event from GitHub does not have the expected form. */
export class PayloadError extends Error {}

const COMMIT = /^[0-9a-f]{40}$/;

/** Reads a value such as "pull_request.head.sha". Returns undefined if it is not there. */
export function readValue(payload: unknown, path: string): unknown {
  let value = payload;
  for (const key of path.split('.')) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) {
      return undefined;
    }
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

export function readText(payload: unknown, path: string): string {
  const value = readValue(payload, path);
  // PostgreSQL cannot store the NUL character in a text.
  if (typeof value !== 'string' || value === '' || value.includes('\0')) {
    throw new PayloadError(`${path} must be a text.`);
  }
  return value;
}

export function readId(payload: unknown, path: string): number {
  const value = readValue(payload, path);
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new PayloadError(`${path} must be a whole number above 0.`);
  }
  return value;
}

export function readCommit(payload: unknown, path: string): string {
  const value = readText(payload, path);
  if (!COMMIT.test(value)) {
    throw new PayloadError(`${path} must be a full commit ID.`);
  }
  return value;
}

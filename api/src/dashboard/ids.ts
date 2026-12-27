/** The same answer for "does not exist" and "not allowed", so nobody can find out which. */
export const NOT_FOUND = {
  message: 'This does not exist, or you have no write access to it on GitHub.',
};

/** 18 digits always fit in PostgreSQL's bigint. */
export function isId(value: string): boolean {
  return /^\d{1,18}$/.test(value);
}

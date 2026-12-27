import type { Pool, PoolClient } from 'pg';

/** Saves everything that `work` changes, or nothing if it fails. */
export async function inTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let isBroken = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch((rollbackError: unknown) => {
      isBroken = true;
      console.error('Could not undo a failed change:', rollbackError);
    });
    throw error;
  } finally {
    // true removes a connection from the pool that cannot be used again.
    client.release(isBroken);
  }
}

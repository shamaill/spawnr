import type { Pool } from 'pg';
import type { InstalledRepository, Owner } from './github-app.js';

/** Saves repositories as projects of the App's owner. The dashboard has a form for more. */
export async function saveProjects(
  pool: Pool,
  owner: Owner,
  repositories: InstalledRepository[],
): Promise<void> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO users (github_id, username, avatar_url) VALUES ($1, $2, $3)
     ON CONFLICT (github_id) DO UPDATE
     SET username = excluded.username, avatar_url = excluded.avatar_url
     RETURNING id`,
    [owner.githubId, owner.username, owner.avatarUrl],
  );
  for (const repository of repositories) {
    await pool.query(
      `INSERT INTO projects (repo_full_name, installation_id, created_by) VALUES ($1, $2, $3)
       ON CONFLICT (repo_full_name) DO UPDATE SET installation_id = excluded.installation_id`,
      [repository.fullName, repository.installationId, result.rows[0]?.id],
    );
  }
}

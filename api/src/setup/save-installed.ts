import pg from 'pg';
import { loadConfig } from '../config.js';
import { listInstalledRepositories, readApp } from './github-app.js';
import { saveProjects } from './projects.js';

// Runs on the server after each deployment. The setup page runs on another computer
// and cannot reach the server's database, so the projects are saved here.
const { databaseUrl, github } = loadConfig(process.env);
const repositories = await listInstalledRepositories(github);
const usable = repositories.filter((repository) => repository.hasSpawnrFile);
const pool = new pg.Pool({ connectionString: databaseUrl });
try {
  await saveProjects(pool, (await readApp(github)).owner, usable);
  console.log(`Projects: ${usable.map(({ fullName }) => fullName).join(', ') || 'none'}`);
} finally {
  await pool.end();
}

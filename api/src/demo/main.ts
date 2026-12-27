import { type ChildProcess, spawn } from 'node:child_process';
import { get } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadConfig } from '../config.js';
import { type DemoCopy, prepareDemo } from './prepare.js';

// "npm run demo" starts everything for the coupon demo, "npm run demo:reset" restores
// the test data. Only for local work.
const REPOSITORY = 'shamaill/food-delivery-demo';
const PULL_REQUEST = 1;
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
/** The first start also starts PostgreSQL and the cluster. */
const LONGEST_START = 5 * 60_000;

const isReset = process.argv[2] === 'reset';
const config = loadConfig(process.env);
const say = (text: string) => {
  console.log(`[demo] ${text}`);
};

let spawnr: ChildProcess | null = null;
try {
  if (!(await isRunning())) {
    if (isReset) {
      throw new Error('Spawnr is not running. Start it first: npm run demo');
    }
    spawnr = startSpawnr();
    await waitForStart(spawnr);
  }
  await prepare();
} catch (error) {
  console.error(`\n[demo] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
// Spawnr itself keeps running until Ctrl+C, also after a problem, so that its
// messages can still be read.
if (spawnr) {
  process.on('SIGINT', () => undefined);
}

async function prepare(): Promise<void> {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  try {
    const { id } = await prepareDemo(
      {
        pool,
        repository: REPOSITORY,
        number: PULL_REQUEST,
        doCopiesRun: (copy) => doBothAnswer(copy, '/api/health'),
        // The list of restaurants comes from the database of the copy.
        haveCopiesData: (copy) => doBothAnswer(copy, '/api/restaurants'),
        pause,
        say,
      },
      isReset,
    );
    console.log(
      `\n[demo] Ready. Open this page in Chrome:\n\n  ${config.dashboardUrl}/#/prs/${id}\n`,
    );
  } finally {
    await pool.end();
  }
}

function startSpawnr(): ChildProcess {
  const command = ['npm', 'run', 'dev'];
  // A Mac that falls asleep loses events and stops all jobs. A closed lid still does that.
  const [program = '', ...values] =
    process.platform === 'darwin' ? ['caffeinate', '-di', ...command] : command;
  return spawn(program, values, { cwd: ROOT, stdio: 'inherit' });
}

async function waitForStart(child: ChildProcess): Promise<void> {
  const stopped = new Promise<never>((_resolve, reject) => {
    child.once('error', reject);
    child.once('exit', () => {
      reject(new Error('Spawnr has stopped. The reason is above.'));
    });
  });
  // Spawnr is also stopped later, with Ctrl+C. That is not a problem.
  stopped.catch(() => undefined);
  for (let waited = 0; waited < LONGEST_START; waited += 1000) {
    if (await isRunning()) {
      return;
    }
    await Promise.race([pause(1000), stopped]);
  }
  throw new Error('Spawnr did not start in time. The reason is above.');
}

/** Asks through the dashboard, so this is true only if the dashboard, the API and its database run. */
function isRunning(): Promise<boolean> {
  return answers(new URL('/api/health', config.dashboardUrl));
}

async function doBothAnswer({ beforeUrl, afterUrl }: DemoCopy, path: string): Promise<boolean> {
  const urls = [beforeUrl, afterUrl].filter((url) => url !== null);
  const answered = await Promise.all(urls.map((url) => answers(new URL(path, url))));
  return urls.length === 2 && answered.every(Boolean);
}

/** Not fetch: outside a browser, macOS does not know names that end in .localhost. */
function answers(url: URL): Promise<boolean> {
  return new Promise((resolve) => {
    const request = get(
      {
        host: 'localhost',
        port: url.port || 80,
        path: url.pathname,
        headers: { Host: url.host },
        timeout: 3000,
      },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      },
    );
    request.on('timeout', () => request.destroy());
    request.on('error', () => {
      resolve(false);
    });
  });
}

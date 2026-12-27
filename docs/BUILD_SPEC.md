# Spawnr build spec

This file tells the coding agent exactly what to build. Put it at `docs/BUILD_SPEC.md` in the `spawnr` repository.

## 1. Goal

When a developer opens a pull request (PR) on GitHub, Spawnr starts two temporary copies of the full app:

- **Before:** the code from the commit the PR started from
- **After:** the code from the PR

Both have a frontend, a backend and a PostgreSQL database with the same starting data. The reviewer uses both, sees what differs in the databases, and decides on GitHub whether to merge. Spawnr deletes both copies when the PR closes.

Spawnr only shows differences. It never says whether the code is right or wrong.

### Must have

1. Before and After view on one page
2. Database changes view, with a reset button

### Only if everything else works

3. One click moves both apps (milestone 8)

## 2. Repositories

There are two separate repositories.

**`spawnr`** is the product:

```
spawnr/
  AGENTS.md
  docs/BUILD_SPEC.md
  api/            Node.js, Express, TypeScript
  dashboard/      React, Vite, Tailwind CSS, TypeScript
  worker/         Python
  db/migrations/  Spawnr's own database
  deploy/         Kubernetes files and server setup notes
  scripts/        Local cluster and image loading
  docker-compose.yml   PostgreSQL for local work
```

**`food-delivery-demo`** is the sample app that Spawnr runs. PRs are opened here:

```
food-delivery-demo/
  frontend/  backend/  backend/db/migrations/  db/seed.sql
  spawnr.yml
  .github/workflows/spawnr-build.yml
```

## 3. Fixed decisions

Do not change these without asking.

| Topic | Decision |
| --- | --- |
| Languages | TypeScript for API and dashboard, Python for the worker |
| Jobs | A `jobs` table in PostgreSQL. No Redis or other queue |
| Taking a job | `SELECT ... FOR UPDATE SKIP LOCKED`, one running job per PR |
| Kubernetes locally | k3d (k3s inside Docker) |
| Kubernetes on AWS | k3s on one EC2 server with Ubuntu |
| GitHub connection | One GitHub App for events, comments and login |
| Images | Built by GitHub Actions for ARM and Intel, stored in GitHub Container Registry |
| Before version | The PR's merge base commit. If it has no image, use the newest built commit on main and show a note |
| After version | The newest commit of the PR |
| Namespaces | One per copy: `spawnr-<projectId>-pr-<number>-before` and `-after` |
| Reading a copy's database | The worker runs `psql` inside the database pod through the Kubernetes API |

## 4. Rules for an app that Spawnr runs

- The frontend calls the backend with a relative path: `/api/...`. It must never contain a fixed backend address, because each copy has a different address and images are built only once.
- The backend reads `DATABASE_URL` and `PORT` from the environment.
- The backend has `GET /api/health`, which returns 200 only when the database is reachable.
- Migrations run with one command and can be run again safely.
- Every table has a primary key. The demo app uses whole-number IDs, not random ones, so rows can be matched between copies.
- Containers do not run as root.
- The app must allow the Spawnr dashboard to show it inside a page (iframe).

### `spawnr.yml`

```yaml
version: 1
name: food-delivery
services:
  frontend:
    build: ./frontend
    port: 3000
  backend:
    build: ./backend
    port: 5000
    health: /api/health
database:
  type: postgres
  migrate: ["npm", "run", "migrate"]
  test_data: ./db/seed.sql
  ignore_columns: [created_at, updated_at]
```

Check this file against a schema. If it is wrong, set the PR to Failed and say which field is wrong. Read it from the Before commit.

## 5. How a copy is created

The order matters. Both databases must start with the same data, even if the PR changes the database structure.

1. Create the namespace with labels, memory limits and network policies.
2. Start PostgreSQL with temporary storage and wait until it is ready.
3. Run migrations with the **Before** backend image. Do this in both copies.
4. Load `seed.sql` from the **Before** commit. Do this in both copies.
5. In the After copy only, run migrations with the **After** backend image.
6. Start the backend and wait for its health check.
7. Start the frontend and wait for it.
8. Create the public address. `/api` goes to the backend and everything else goes to the frontend.
9. When both copies are ready, set the PR to Ready.

If any step fails, save the logs, set the PR to Failed and keep the error message readable.

**Reset** empties both databases, repeats steps 3 to 5 and restarts both backends.

**New commit on the PR:** replace the After copy with the new version, then reset both databases. If more commits arrive meanwhile, only the newest one matters. If the merge base has changed too, create both copies again.

## 6. GitHub

### GitHub App

- Permissions: Pull requests (read and write), Contents (read), Actions (read), Metadata (read)
- Events: `pull_request`, `workflow_run`
- Secrets: app ID, private key, webhook secret, client ID, client secret

### Build workflow in the demo repository

- Runs on pull requests and on pushes to main.
- Builds the frontend and backend images and pushes them to `ghcr.io/<owner>/<repo>-frontend` and `-backend`.
- Tags each image with the full commit ID. On a pull request, use the PR's head commit (`github.event.pull_request.head.sha`). `github.sha` is a temporary merge commit there and must not be used.

### Events

| Event | What the API does |
| --- | --- |
| PR opened or reopened | Save the PR with status Building |
| New commit pushed | Save the new commit with status Building |
| Build finished, success | Add a `create` or `update_after` job |
| Build finished, failure | Set status to Failed and link to the build |
| PR closed or merged | Add a `delete` job |

- Verify the `X-Hub-Signature-256` header on the raw request body.
- GitHub can send the same event twice. Save the delivery ID and ignore repeats.
- Ignore PRs where the head repository is different from the base repository.
- Answer GitHub quickly. The real work happens in jobs.
- Keep one Spawnr comment per PR and edit it. Do not post a new comment each time.

### Login

Users sign in with GitHub. A user can open a project only if GitHub says they have write access to that repository.

## 7. Spawnr's own database

| Table | Main columns |
| --- | --- |
| `users` | id, github_id, username, avatar_url |
| `sessions` | token_hash, user_id, expires_at |
| `projects` | id, repo_full_name, installation_id, created_by |
| `pull_requests` | id, project_id, number, title, author, before_sha, after_sha, status, is_open, error, before_note, before_url, after_url, github_comment_id, commented_at, last_used_at, updated_at |
| `jobs` | id, pull_request_id, type, status, attempts, error, created_at, started_at, finished_at |
| `comparisons` | id, pull_request_id, result (JSON), created_at |
| `logs` | id, pull_request_id, copy, service, text, created_at |
| `webhook_deliveries` | delivery_id, received_at |

- `is_open` says whether the PR is still open on GitHub. This is separate from `status`, which describes the copies.
- `before_note` is the note shown when Before does not use the exact merge base commit.
- `github_comment_id` is the one Spawnr comment on the PR, so it can be edited.
- `commented_at` is the `updated_at` value that the comment shows. If the two differ, the worker edits the comment.
- `before_sha` can be empty until the merge base is known.

PR status is one of: `waiting`, `building`, `starting`, `ready`, `failed`, `deleted`.

Job type is one of: `create`, `update_after`, `reset`, `compare`, `delete`.

Job status is one of: `queued`, `running`, `succeeded`, `failed`, `cancelled`.

- A failed job is tried up to 3 times. After a failed try it goes back to `queued`. After the third it becomes `failed`.
- A job that has been running for more than 15 minutes counts as failed.
- `delete` must succeed even if the copy is already gone.
- When a PR closes, cancel its waiting jobs.

## 8. API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | /api/health | Check that the API runs and can reach its database |
| GET | /api/auth/github | Start GitHub login |
| GET | /api/auth/github/callback | Finish login |
| POST | /api/auth/logout | Sign out |
| GET | /api/me | Current user |
| POST | /api/webhooks/github | Receive GitHub events |
| GET, POST | /api/projects | List or add projects |
| GET | /api/projects/:id/prs | List PRs and their status |
| GET | /api/prs/:id | One PR with both addresses |
| POST | /api/prs/:id/compare | Add a compare job |
| GET | /api/prs/:id/changes | Newest comparison result |
| POST | /api/prs/:id/reset | Add a reset job |
| POST | /api/prs/:id/restart | Add a create job for a deleted copy, if the PR is still open |
| POST | /api/prs/:id/used | Update `last_used_at` while the page is open |
| GET | /api/prs/:id/logs | Saved logs |
| DELETE | /api/prs/:id/copies | Add a delete job |

Every endpoint except health, login and webhooks needs a signed-in user with access to that project. The dashboard asks for the status every 3 seconds while something is running.

## 9. Database comparison

1. List the tables in both copies. Report tables that exist on one side only.
2. Compare the columns of shared tables. Report added, removed and changed columns.
3. For each shared table, match rows by primary key.
4. Compare the columns that exist on both sides, except those in `ignore_columns`.
5. Skip the migration tool's own table.
6. If a table has no primary key, skip it and say so.
7. Stop at 500 differences per table and say that there are more.

`NULL` and an empty text are different. Do not compare numbers as rounded decimals.

Result format:

```json
{
  "structure": [
    { "table": "orders", "column": "coupon_id", "change": "added" }
  ],
  "tables": [
    {
      "name": "orders",
      "truncated": false,
      "rows": [
        {
          "key": { "id": 7 },
          "change": "changed",
          "columns": {
            "total": { "before": "1000", "after": "900" },
            "discount": { "before": "0", "after": "100" }
          }
        }
      ]
    }
  ],
  "skipped": [{ "table": "events", "reason": "no primary key" }]
}
```

`change` for a row is `changed`, `only_before` or `only_after`. A row on one side only lists the values of that side.

`change` in `structure` is `added`, `removed` or `changed`. A changed column also has its types in `before` and `after`. For a table on one side only, `column` is `null`.

**Known limit:** rows match only if the reviewer does the same actions in the same order in both copies. Show this as a short tip in the dashboard.

## 10. Dashboard

1. **Login:** one button.
2. **Projects:** list of repositories, and a form to add one.
3. **PR list:** number, title, author, status and time of the last update.
4. **PR page:** the main screen.
   - Before on the left and After on the right, clearly labelled, each with an "Open in new tab" button
   - Below them, the database changes view with a "Compare now" button and a "Reset data" button
   - Changed values shown next to each other. Do not use colour alone to show meaning
   - On a narrow screen, tabs instead of two columns
   - Clear screens for waiting, building, starting, failed (with logs) and deleted (with "Start again")

Do not show words such as "correct", "wrong", "passed" or "safe to merge". Spawnr does not judge code.

## 11. Safety and limits

- Network policy in every copy: block all traffic by default. Then allow traffic inside the same namespace, traffic from the ingress controller, and DNS. No other outgoing traffic.
- App containers: not root, no privilege escalation, no Kubernetes token mounted.
- Memory limit of 256 MB per container. Measured in milestone 2: the highest use was about 100 MB, so it is enough.
- At most 3 PRs running at once. Others stay in `waiting`, oldest first.
- A clean-up check runs every 2 minutes. It deletes copies whose PR is closed, copies not used for 24 hours, and Spawnr namespaces with no matching PR.
- Test data only. Never use real customer data or real keys.

## 12. Milestones

Finish one, check it, commit it, then start the next.

### 0. Project setup
Create the `spawnr` folders, local PostgreSQL, first migration, lint, types and one simple test in each part. Fill in the commands in `AGENTS.md`.
**Done when:** one command starts local development, and all tests run.

### 1. Sample app
Build `food-delivery-demo`: view restaurants and menu, add to cart, apply a coupon, place an order, view orders. No real payment. On main, include the coupon bug: the 10% coupon is accepted but the discount is not applied. Make a branch `fix-coupon` with the fix.
**Done when:** the app runs with Docker, and an order of Rs 1,000 saves 1,000 on main and 900 on `fix-coupon`.

### 2. Worker creates and deletes copies
Build a command-line tool: `spawnr-worker create`, `reset` and `delete` with a repository, PR number and two commits. Use k3d and images loaded by hand.
**Done when:** one command gives two working addresses, one copy cannot reach the other, delete leaves nothing behind, and running delete twice gives no error. Report the real memory use.

### 3. GitHub connection
GitHub App, build workflow, signed webhooks, jobs table, worker loop and the PR comment. For local work, forward events with smee.io.
**Done when:** opening a PR creates both copies and a comment, a new commit updates After, and closing the PR deletes both. A fork PR and a wrong signature are refused.

### 4. Dashboard with Before and After view
Login, projects, PR list and PR page. Check early that the demo app's cart and login cookies work inside the page. If a browser blocks them, tell me the options.
**Done when:** a reviewer can place an order in both copies from one page, and every status has a clear screen.

### 5. Database changes view
Comparison, saved results, reset and the view.
**Done when:** the coupon example shows total 1000 and 900. Ten test cases with known answers pass: added row, removed row, changed value, NULL and empty text, ignored column, added column, removed column, table without a primary key, table on one side only, and no differences.

### 6. AWS
Install k3s on EC2, HTTPS addresses (nip.io until there is a domain, see 6.4 in `OPEN_QUESTIONS.md`), deploy Spawnr, clean-up and the limit of 3 PRs. Write the steps in `deploy/README.md`. I run commands that cost money or change AWS myself.
**Done when:** three PRs run at once, a fourth waits, and unused copies are removed.

### 7. Student test and final checks
Prepare six PRs in the demo app, some with hidden bugs. Fix problems found, and finish the README and setup guide.
**Done when:** a new person can set up Spawnr using only the guide.

### 8. Optional: one click moves both apps
Only after milestone 7, and only if I ask. Look at Browsersync first.

## 13. Targets

- Both addresses are ready within 5 minutes after the build finishes
- Both copies are deleted within 5 minutes after the PR closes
- Three PRs run at the same time on one server with 8 GB of memory

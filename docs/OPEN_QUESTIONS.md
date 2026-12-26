# Open questions

These are points in `docs/BUILD_SPEC.md` that are unclear, risky or in conflict.

At the start of each milestone, the coding agent reads this file and decides the open items for that milestone, as described under "Autonomous mode" in `AGENTS.md`. The suggestions are not decisions. When an item is decided, change its status to `decided`, write the decision next to it, and update the spec if needed.

## Milestone 1: Sample app

### 1.1 Demo app login

- **Problem:** Milestone 4 tests "cart and login cookies", but the demo app in milestone 1 has no login.
- **Suggestion:** Use a cart cookie only, with no login.
- **Status:** decided
- **Decision:** The demo app has a cart cookie and no login.

### 1.2 Port 5000 on macOS

- **Problem:** Port 5000 is often used by AirPlay on macOS, so the demo backend may need a different port on the Mac.
- **Suggestion:** Keep port 5000 inside the container, as in `spawnr.yml`, and use another port such as 5001 on the Mac.
- **Status:** decided
- **Decision:** Port 5001 on the Mac, port 5000 in the container.

## Milestone 2: Worker creates and deletes copies

### 2.1 Where `spawnr.yml` and `seed.sql` come from

- **Problem:** The worker needs both files from the Before commit, but GitHub is not connected until milestone 3.
- **Suggestion:** Read them from a local clone of the demo repository.
- **Status:** decided
- **Decision:** The worker reads them from a local clone with `git show <commit>:<file>`. This never changes the clone's branch or files. Milestone 3 reads them from GitHub.

### 2.2 Memory on the local computer

- **Problem:** The Mac has 8 GB of memory, and Docker is set to use about 4 GB of it. This is tight for k3d and two copies.
- **Suggestion:** Run one PR at a time locally.
- **Status:** decided
- **Decision:** One PR at a time locally. The cluster runs without k3s's metrics server and storage service, because Spawnr uses neither.
- **Measured on 27 December 2026:** the 256 MB limit is enough. The highest use was 90 MiB for a database, 37 MiB for a backend and 13 MiB for a frontend. Running the migration command inside a backend raised that container to 99 MiB. The whole cluster with both copies used about 1.2 GiB.

### 2.3 The project ID before there is a projects table

- **Problem:** Namespaces are named `spawnr-<projectId>-pr-<number>-before`, but projects are first saved in milestone 3.
- **Status:** decided
- **Decision:** For now the ID is the first 8 characters of a SHA-256 hash of the repository name. Milestone 3 replaces it with the ID from the `projects` table.

### 2.4 A new pod cannot use the network at once

- **Problem:** k3s needs a moment to add a new pod to the network policies and refuses its traffic until then. In the first real run this made a migration fail.
- **Status:** decided
- **Decision:** Each migration pod first waits until it can reach the database. The migration itself is never repeated, so a real failure is shown at once.

### 2.5 Libraries for the worker

- **Problem:** The spec does not name the worker's libraries.
- **Status:** decided
- **Decision:** `kubernetes` (the official client), `pyyaml` (reads `spawnr.yml`) and `pydantic` (checks it against a schema). The official client already needs the other two.

### 2.6 Local addresses and Safari

- **Problem:** Each copy needs its own address without buying a domain or changing system files.
- **Status:** decided
- **Decision:** Copies use `http://<namespace>.localhost:8090`. Chrome and Firefox send every `.localhost` name to this computer. Safari may not find these names, so use Chrome or Firefox locally. AWS uses a real domain.

### 2.7 What stays after a failed create

- **Problem:** The spec does not say whether a failed copy is deleted.
- **Status:** decided
- **Decision:** It stays, so it can be examined, and its logs are saved in `.local/logs/`. Running `create` again replaces it, and `delete` removes it.

### 2.8 Arguments of `delete`

- **Problem:** The spec lists two commits for all three commands, but deleting does not depend on a commit.
- **Status:** decided
- **Decision:** `delete` takes only the repository and the PR number.

## Milestone 3: GitHub connection

### 3.1 ARM and Intel images

- **Problem:** The Mac is ARM, but GitHub normally builds Intel images, which may not run in local k3d.
- **Suggestion:** Choose one of these:
  - Option A: build images for both ARM and Intel.
  - Option B: build only ARM images on GitHub's ARM runner, and use an ARM server on AWS.
- **Status:** open

### 3.2 Private images

- **Problem:** Private images in GitHub Container Registry need a login that the spec does not include.
- **Suggestion:** Make the demo app's images public.
- **Status:** open

### 3.3 The merge base can move

- **Problem:** If main is merged into the PR branch, the merge base changes, but the spec only updates the After copy.
- **Suggestion:** Recreate the Before copy too when the merge base changes.
- **Status:** open

### 3.4 Before falls back to a newer commit

- **Problem:** If the merge base has no image, Before uses the newest built commit on main. Its database may have migrations that the PR does not know, so the After copy can fail.
- **Suggestion:** Show a clear error that asks the developer to update the PR branch.
- **Status:** open

### 3.5 Delete waits for a running job

- **Problem:** Only one job runs per PR, and a job can run for up to 15 minutes. The target is to delete both copies within 5 minutes after the PR closes.
- **Suggestion:** A running job checks between its steps whether the PR has closed, and stops if it has.
- **Status:** open

### 3.6 Who edits the PR comment

- **Problem:** The spec does not say whether the API or the worker edits the PR comment.
- **Suggestion:** The worker edits it, because it knows when the copies are ready. It then also needs the GitHub App key.
- **Status:** open

## Milestone 4: Dashboard with Before and After view

### 4.1 Login sessions

- **Problem:** The database has no place to store login sessions.
- **Suggestion:** Add a `sessions` table in a new migration.
- **Status:** open

### 4.2 The demo app is not tested inside an iframe

- **Problem:** The demo app and its cart cookie were only tested in a normal browser tab, not inside an iframe. The cookie is `SameSite=Lax`, and browsers do not send such a cookie from an iframe when the page around it belongs to a different site.
- **Suggestion:** Test this first in milestone 4, before building the rest of the PR page. Test both addresses: local, and the shared parent domain planned for AWS.
- **Status:** open

## Milestone 6: AWS

### 6.1 Copies are open to anyone with the address

- **Problem:** Anyone who has a copy's address can open it.
- **Suggestion:** Accept this, because the copies hold test data only, and state it as a known limit.
- **Status:** open

### 6.2 Unused PRs can block others

- **Problem:** At most 3 PRs run at once, and unused copies stay for 24 hours. Three unused PRs can block a fourth for up to a day.
- **Suggestion:** Keep the rule, and let users delete copies by hand.
- **Status:** open

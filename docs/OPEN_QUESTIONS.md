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
- **Status:** open

### 2.2 Memory on the local computer

- **Problem:** The Mac has 8 GB of memory, and Docker is set to use about 4 GB of it. This is tight for k3d and two copies.
- **Suggestion:** Run one PR at a time locally.
- **Status:** open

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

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
- **Decision:** For now the ID is the first 8 characters of a SHA-256 hash of the repository name. Since milestone 3, real PRs use the ID from the `projects` table. Copies made by hand with the command keep the hash, so the two never mix.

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
- **Decision:** Copies use `http://<namespace>.spawnr.localhost:8090` (until milestone 4: `<namespace>.localhost`, see 4.2). Chrome and Firefox send every `.localhost` name to this computer. Safari may not find these names, so use Chrome or Firefox locally. AWS uses a real domain.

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
- **Status:** decided
- **Decision:** Option B, chosen by the project owner. GitHub's `ubuntu-24.04-arm` runner builds only ARM images, so milestone 6 needs an ARM server on AWS. **Changed in milestone 6, see 6.3.**

### 3.2 Private images

- **Problem:** Private images in GitHub Container Registry need a login that the spec does not include.
- **Suggestion:** Make the demo app's images public.
- **Status:** decided
- **Decision:** The images are public. They were public from the first build, because the repository is public. This was checked by reading them without a login.

### 3.3 The merge base can move

- **Problem:** If main is merged into the PR branch, the merge base changes, but the spec only updates the After copy.
- **Suggestion:** Recreate the Before copy too when the merge base changes.
- **Status:** decided
- **Decision:** The worker looks up the merge base for every new commit. If it changed, both copies are created again.

### 3.4 Before falls back to a newer commit

- **Problem:** If the merge base has no image, Before uses the newest built commit on main. Its database may have migrations that the PR does not know, so the After copy can fail.
- **Suggestion:** Show a clear error that asks the developer to update the PR branch.
- **Status:** decided
- **Decision:** The comment shows which commit Before uses. If a copy then fails, the error also asks the developer to merge the target branch into the PR branch.

### 3.5 Delete waits for a running job

- **Problem:** Only one job runs per PR, and a job can run for up to 15 minutes. The target is to delete both copies within 5 minutes after the PR closes.
- **Suggestion:** A running job checks between its steps whether the PR has closed, and stops if it has.
- **Status:** decided
- **Decision:** Before each step, the job checks whether the PR was closed or has a newer commit, and stops if so. Measured on 27 December 2026: a PR that was closed in the middle of a create job was cleaned up 35 seconds later.

### 3.6 Who edits the PR comment

- **Problem:** The spec does not say whether the API or the worker edits the PR comment.
- **Suggestion:** The worker edits it, because it knows when the copies are ready. It then also needs the GitHub App key.
- **Status:** decided
- **Decision:** The worker edits it. The new column `pull_requests.commented_at` shows whether the comment is out of date. The API never calls GitHub, and a comment that fails is tried again after a minute.

### 3.7 Libraries for the GitHub connection

- **Problem:** The spec does not name libraries for these parts.
- **Status:** decided
- **Decision:** Worker: `psycopg` (PostgreSQL) and `pyjwt` with `cryptography` (signs in as the GitHub App, which needs an RSA signature). API: `smee-client`, only for local work. Requests to GitHub use `urllib3` in the worker, which the Kubernetes client already needs, and the built-in `fetch` in the API.

### 3.8 How a project is added before there is a dashboard

- **Problem:** The API ignores repositories that are not projects, but the form to add one comes in milestone 4.
- **Status:** decided
- **Decision:** `npm run github:setup` creates the GitHub App with GitHub's manifest flow. After the installation it saves every chosen repository that has a `spawnr.yml` as a project of the App's owner.

### 3.9 The private key in `.env`

- **Problem:** The key has many lines, and programs read such values from `.env` differently.
- **Status:** decided
- **Decision:** It is saved as base64 on one line, in `GITHUB_APP_PRIVATE_KEY_BASE64`. Base64 is not encryption, so `.env` must stay private.

### 3.10 A PR with merge conflicts is never built

- **Problem:** GitHub does not start the build of a PR that has merge conflicts, and sends no event about it. The PR stays `building`. This happened in the real test.
- **Status:** decided
- **Decision:** The comment mentions merge conflicts while a PR is `building`. The build starts after the conflict is resolved and pushed.

### 3.11 Events that arrive while Spawnr is not running

- **Problem:** smee.io does not keep events. If the computer sleeps or `npm run dev` is stopped, events are lost.
- **Status:** decided
- **Decision:** Accept this for local work. The event can be sent again on GitHub, in the App's settings under Advanced > Recent Deliveries. On AWS, GitHub reaches the API directly. The clean-up check in milestone 6 is also planned for closed PRs, so it must ask GitHub which PRs are still open.

### 3.12 Pause between tries

- **Problem:** The spec allows 3 tries but names no pause. Without one, a short problem uses up all tries within seconds.
- **Status:** decided
- **Decision:** 15 seconds after the first failed try and 30 seconds after the second.

## Milestone 4: Dashboard with Before and After view

### 4.1 Login sessions

- **Problem:** The database has no place to store login sessions.
- **Suggestion:** Add a `sessions` table in a new migration.
- **Status:** decided
- **Decision:** The browser gets a random token in a cookie that JavaScript cannot read. The new table `sessions` holds only the token's SHA-256 hash, so a copy of the database does not let anybody sign in. A login lasts 7 days. The user's GitHub token is used once, to read who they are, and is not saved.

### 4.2 The demo app is not tested inside an iframe

- **Problem:** The demo app and its cart cookie were only tested in a normal browser tab, not inside an iframe. The cookie is `SameSite=Lax`, and browsers do not send such a cookie from an iframe when the page around it belongs to a different site.
- **Suggestion:** Test this first in milestone 4, before building the rest of the PR page. Test both addresses: local, and the shared parent domain planned for AWS.
- **Status:** decided
- **Tested on 27 December 2026 in Chrome 159:** with the dashboard on `localhost` and the copies on `<namespace>.localhost`, the app was shown but the cart stayed empty. Browsers treat these names as different sites.
- **Decision:** Everything shares one parent name. Locally the dashboard is `http://spawnr.localhost:5173` and the copies are `http://<namespace>.spawnr.localhost:8090`. The cart then works in both copies, even when Chrome blocks third-party cookies, and the demo app needs no change. On AWS the dashboard and the copies must also share a parent domain, for example `spawnr.example.com` and `*.spawnr.example.com`.

### 4.3 How write access is checked

- **Problem:** The spec asks for write access, but not how or how often it is checked. The page asks for the status every 3 seconds, and GitHub limits the number of questions.
- **Status:** decided
- **Decision:** The API asks GitHub as the App and uses the answer for one minute. If GitHub cannot be reached, it uses the last answer for up to one hour. Somebody who loses access can therefore still open the project for a minute, or for an hour while GitHub is unreachable.

### 4.4 The copies run code from the PR on the dashboard's own site

- **Problem:** Because of decision 4.2, the browser treats the dashboard and the copies as one site and sends the login cookie to the dashboard even when a copy asks for it. Code in a PR could try to press buttons in the reviewer's name.
- **Status:** decided
- **Decision:** The API refuses every change whose `Origin` header is not the dashboard's address. A browser sets this header itself, and a page cannot change it. The login cookie belongs to the dashboard's exact name, so the copies never receive it.

### 4.5 The login address

- **Problem:** The GitHub App knows only the callback address on `localhost`, but the dashboard now runs on `spawnr.localhost`.
- **Status:** decided
- **Decision:** The API accepts the callback on `localhost` and moves the browser on to the dashboard's address. The App's settings on GitHub need no change.

### 4.6 When a button may be used

- **Problem:** The spec does not say what happens when somebody presses a button at the wrong moment.
- **Status:** decided
- **Decision:** Compare and reset need the status `ready`. "Start again" needs `deleted` or `failed` and an open PR. A second click while the job waits or runs changes nothing. Reset and delete cancel a waiting comparison. Everything else gets a clear message.

## Milestone 5: Database changes view

### 5.1 Details of the result that the spec does not name

- **Status:** decided
- **Decision:**
  - A table on one side only has `"column": null` in `structure`.
  - A changed column also shows its old and new type.
  - A row on one side only lists only the values of that side.
  - All values are text, exactly as PostgreSQL shows them.
  - Whole and decimal numbers are compared exactly by value, so 1000 and 1000.00 are equal.
  - A table whose primary key differs between the copies is skipped with this reason.
  - `jsonb` sorts the names of the columns itself, so they can appear in another order than in the table.

### 5.2 A comparison that fails

- **Problem:** The spec sets the PR to `failed` when a job fails, but a comparison changes nothing.
- **Status:** decided
- **Decision:** The copies stay `ready`, and the page shows why the comparison did not finish.

### 5.3 Old comparisons

- **Problem:** After a reset or a new commit, the saved comparison describes data that no longer exists.
- **Status:** decided
- **Decision:** It is deleted when such a job starts.

### 5.4 Comparing without a connection to GitHub

- **Problem:** `ignore_columns` is in `spawnr.yml`, so every comparison would need GitHub.
- **Status:** decided
- **Decision:** The worker remembers files of a fixed commit until it stops, because they can never change. A comparison or reset then also works while GitHub cannot be reached.

### 5.5 Commands for the demo

- **Status:** decided
- **Decision:** `npm run demo` and `npm run demo:reset` work with PR 1 of the demo app. They add the same jobs as the buttons on the page. On a Mac, `npm run demo` also uses the built-in `caffeinate`, so the computer does not fall asleep. A closed lid still puts it to sleep.
- **Empty databases after `cluster:stop`:** Kubernetes can then replace the pods, and the databases use temporary storage. The apps then run but have no data, although the page says Ready. `npm run demo` notices this and restores the test data. After `npm run dev`, choose "Reset data".

## Milestone 6: AWS

### 6.1 Copies are open to anyone with the address

- **Problem:** Anyone who has a copy's address can open it.
- **Status:** decided
- **Decision:** Accepted as a known limit, because the copies hold test data only. The addresses are also public in the PR comment. The dashboard itself needs a login.

### 6.2 Unused PRs can block others

- **Problem:** At most 3 PRs run at once, and unused copies stay for 24 hours. Three unused PRs can block a fourth for up to a day.
- **Status:** decided
- **Decision:** The rule stays. Users can delete copies by hand and start them again later.

### 6.3 Intel server

- **Problem:** Decision 3.1 planned an ARM server, but the server of the AWS Free plan is `m7i-flex.large`, which has an Intel processor.
- **Status:** decided
- **Decision:** The images are built for ARM and Intel, each on its own type of GitHub runner. A last step joins both under one tag, the commit ID. Each computer then gets the right one by itself.

### 6.4 No domain

- **Problem:** The spec plans a wildcard domain, but there is no domain yet.
- **Status:** decided by the project owner
- **Decision:** nip.io names with the fixed IP: `spawnr.<ip>.nip.io` for the dashboard and `<namespace>.spawnr.<ip>.nip.io` for the copies. The main address is one setting, `SPAWNR_BASE_URL`.
- **Tested on 27 December 2026:** the cart works inside the page in Chrome 159, also when it blocks third-party cookies.

### 6.5 Certificates

- **Problem:** nip.io has no wildcard certificates, so every copy needs its own. Let's Encrypt gives only 5 equal certificates each week.
- **Status:** decided
- **Decision:** Traefik, which k3s already includes, gets them with the HTTP-01 check and keeps them on the disk. A copy that is created again has the same address and uses the saved certificate. No extra program is needed. A copy counts as ready only when its certificate is accepted.

### 6.6 How a place is counted

- **Problem:** "At most 3 PRs" could count the status or the real copies.
- **Status:** decided
- **Decision:** The worker counts the PRs that have a namespace in the cluster. So copies that failed also count, because they still use memory. A PR that already has copies keeps its place when a new commit arrives.

### 6.7 Clean-up check

- **Status:** decided
- **Decision:**
  - "Not used" means that nobody opened the PR's page and the PR did not change for 24 hours. The copies are deleted, but the PR stays open and can be started again.
  - Because of lost events (see 3.11), the check asks GitHub which PRs are open. It asks a second time about a PR that is missing in the list, because GitHub's list can be a moment late.
  - Copies made by hand with the command have their own label. The check leaves them alone.

### 6.8 How the worker reaches the cluster on AWS

- **Problem:** The worker accepts only the local cluster.
- **Status:** decided
- **Decision:** On AWS it runs inside the cluster and uses the access that Kubernetes gives to its pod. That access works only for this cluster. A role allows only the calls that the worker needs. Kubernetes roles cannot check labels, so the rule "delete only namespaces with Spawnr's label" stays in the worker's code.

### 6.9 AWS setup

- **Status:** decided
- **Decision:**
  - One CloudFormation file creates everything, because it needs no extra program and one command deletes it all.
  - Secrets are in Parameter Store, encrypted. It is part of Systems Manager and free in this size.
  - The API also serves the finished dashboard, so there is one program and one address less.
  - The budget does not subtract credits. Otherwise the cost would always be 0 and no alert would come.
  - `node-pg-migrate` moved from the development tools to the API's libraries, because the server runs the migrations too.

### 6.10 Events that arrive while the server is stopped

- **Problem:** The server is stopped to save credits, and GitHub does not repeat events by itself.
- **Status:** decided
- **Decision:** Accepted. Closed PRs are found by the clean-up check. For new commits, `deploy/README.md` explains how to send the event again.

## Milestone 7: Student test and final checks

### 7.1 Which six PRs

- **Status:** decided
- **Decision:** Six new PRs, #3 to #8. PR 1 is not one of them, because the README explains its bug. The answers are only in `.local/student-test-answers.md` on the project owner's computer, because this repository is public.

### 7.2 What still needs people

- **Status:** open
- The test with students, and one new person who follows the setup guide. `docs/STUDENT_TEST.md` has the steps and empty tables.

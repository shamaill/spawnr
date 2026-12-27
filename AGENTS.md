# Spawnr: rules for the coding agent

Spawnr starts two temporary copies of an app for every GitHub pull request: Before (the commit the PR started from) and After (the PR code). It shows both side by side and lists what differs in their databases.

Read `docs/BUILD_SPEC.md` before you plan or write code. It is the source of truth. If something is missing there or two parts disagree, follow "Autonomous mode" below.

## Autonomous mode

This section replaces every earlier rule about waiting for my approval. Where the spec says to ask or tell me, decide it as described here and record it. The safety rules below still apply in full.

- Do the whole milestone without asking me. Plan it yourself, build in small steps, and commit after each working step. Then stop: do not start the next milestone.
- For open questions, choose the simplest safe option, usually the suggestion in `docs/OPEN_QUESTIONS.md`, and record the decision there. Do the same for new questions that come up during the work.
- I will not test until the end, so you must. Prove every "Done when" point by really running it. Never claim something you did not run.
- Before finishing, review all your changes against the spec with fresh eyes and fix real problems.
- When all tests pass, push to `shamaill/spawnr` or `shamaill/food-delivery-demo`. Never use `--force`.
- Add steps for my final testing to `docs/FINAL_TESTING.md`, and a simple explanation with likely examiner questions to `docs/VIVA_NOTES.md`.
- Stop only for: passwords or keys, spending money, AWS changes, deleting anything outside this project, or something only I can do. Finish all other work first, then give me one short list.

## How to work

- Work on one milestone from the spec at a time.
- At the start of each milestone, read `docs/OPEN_QUESTIONS.md` and decide its open items for that milestone.
- Keep changes small. Do not edit files that the task does not need.
- Do not add features or services that are not in the spec. Add a library only when the milestone cannot reasonably be done without it, and record why in `docs/OPEN_QUESTIONS.md`.
- Write or update tests with each change. Run them and report the real result.
- Never say something works unless you ran it. If you could not run it, say so.
- Never delete or weaken a test to make it pass.
- If the same fix fails twice, stop repeating it. Write down what you know, find the real cause, and try a different approach.
- When a library or Kubernetes API is involved, check the installed version and its current docs.
- Other projects also use this computer. Never touch their clusters, containers, images or files.

## Explain your work

This is a university project and the team must defend it in a viva. After each task, tell me in simple English:

1. What you changed and why
2. How the main part works
3. How I can test it myself

## Code

- API and dashboard: TypeScript in strict mode. Worker: Python with type hints.
- Clear names and small functions. Comments explain why, not what.
- Validate everything that comes from outside: GitHub events, `spawnr.yml` and user input.
- Handle errors with a clear message. Never hide them with an empty catch.
- Change Spawnr's own database only through migration files.

## Safety rules (never break these)

- Never put secrets in code, logs, tests or commits. Read them from environment variables. Keep `.env.example` up to date with empty values.
- Check GitHub's signature on every webhook before using its contents.
- Ignore PRs that come from forks.
- Only the worker talks to Kubernetes. The API only adds jobs to the database.
- The worker may delete only namespaces with the label `app.kubernetes.io/managed-by=spawnr`.
- Never build shell commands or SQL by joining strings with outside input.
- Do not run commands against the AWS server or delete cloud resources unless I ask in that message.

## Not part of this project

Automatic approval or rejection of PRs, a code editor, payments, other clouds, other database types.

## Commands

Keep this list correct. Run every command from the project root.

First-time setup: install k3d with `brew install k3d`, open Docker Desktop, run `npm install`, run `uv sync --directory worker`, then copy `.env.example` to `.env` and fill in the first four values. Then run `npm run github:setup` once, which fills in the GitHub values.

- Start everything locally: `npm run dev` (starts PostgreSQL and the cluster, applies migrations, then runs the API, dashboard, worker and event forwarding)
- Start the local demo with PR 1: `npm run demo` (like `npm run dev`, but it also waits until both copies answer and prints the page's address)
- Reset the local demo: `npm run demo:reset` (restores the test data in both copies; Spawnr must be running). The steps are in `docs/DEMO_SCRIPT.md`
- Create and install the GitHub App: `npm run github:setup` (opens a local page on port 4010; run it again to add repositories)
- Run API tests: `npm run test:api` (PostgreSQL must be running: `npm run db:start`)
- Run dashboard tests: `npm run test:dashboard`
- Run worker tests: `npm run test:worker` (PostgreSQL must be running)
- Run all tests except the cluster tests: `npm test`
- Create or start the local cluster: `npm run cluster:create` (`cluster:stop` frees its memory, `cluster:delete` removes it)
- Build and load the demo images: `npm run images:load -- <owner/repo> <clone> <commit> [<commit> ...]`
- Run only the worker: `npm run worker -- run`
- Create, reset or delete copies by hand, without GitHub: `npm run worker -- create|reset|delete --repo <owner/repo> --pr <number>`, and for create and reset also `--before <commit> --after <commit> --clone <clone>`
- Run the tests on the real cluster: `npm run test:cluster` (about 4 minutes; needs the cluster and the images of `main` and `fix-coupon`; delete other copies first)
- Check types and lint: `npm run check`

AWS (costs credits; see `deploy/README.md`). These use only the profile `spawnr` and refuse every other account:

- Start or stop the server: `npm run aws:start`, `npm run aws:stop`
- State of the server and remaining credits: `npm run aws:status`
- Deploy the pushed commit: `npm run aws:deploy` (wait for the workflow "Spawnr images" first)
- First installation: `npm run aws:create`, then `npm run aws:github`
- Run one command on the server: `scripts/aws.sh run "<command>"`

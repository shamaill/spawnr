# Spawnr

Spawnr starts two temporary copies of an app for every GitHub pull request: **Before**, without the PR, and **After**, with it. A reviewer uses both side by side and sees what differs in their databases. Spawnr shows differences. It never says whether the code is right.

It is a university project. The sample app is [food-delivery-demo](https://github.com/shamaill/food-delivery-demo).

## How it works

1. A PR is opened. GitHub Actions builds images of the app.
2. GitHub tells Spawnr's API, which adds a job to a table in PostgreSQL.
3. The worker starts both copies in Kubernetes. Each has its own frontend, backend, database and address, and both start with the same test data.
4. Spawnr writes one comment on the PR with both addresses.
5. When the PR is closed, or nobody used the copies for 24 hours, they are deleted. At most 3 PRs run at the same time.

| Folder | Content |
| --- | --- |
| `api/` | Receives GitHub's events and serves the dashboard's data (TypeScript) |
| `dashboard/` | The web page (React) |
| `worker/` | Creates, compares and deletes copies (Python) |
| `db/migrations/` | Spawnr's own database |
| `deploy/` | The AWS server. See [deploy/README.md](deploy/README.md) |

## Set it up on your computer

This guide is for macOS. You need about 8 GB of memory, [Homebrew](https://brew.sh) and a GitHub account.

### 1. Install the programs

```sh
brew install node uv k3d kubectl gh
```

Install [Docker Desktop](https://www.docker.com/products/docker-desktop/), open it and wait until it runs. Node.js must be 22.13 or newer: `node --version`.

### 2. Get an app with a PR

Spawnr needs a repository in which you may install a GitHub App. Create your own copy of the demo app. Do **not** use GitHub's Fork button: PRs of forks are ignored, and forks do not run the build at first.

```sh
gh auth login --scopes workflow
gh auth setup-git
git clone https://github.com/shamaill/food-delivery-demo.git
cd food-delivery-demo
git switch fix-coupon
git switch main
git remote rename origin original
gh repo create food-delivery-demo --public --source . --remote origin
git push -u origin main
cd ..
```

Wait until the first build has finished: `gh run list -R <your name>/food-delivery-demo`.

### 3. Install Spawnr

```sh
git clone https://github.com/shamaill/spawnr.git
cd spawnr
npm install
uv sync --directory worker
cp .env.example .env
```

Open `.env` in an editor and fill in the first three values. For the password, use the output of `openssl rand -hex 16`:

```sh
POSTGRES_PASSWORD=<the password>
POSTGRES_PORT=5434
DATABASE_URL=postgres://spawnr:<the password>@localhost:5434/spawnr
```

Leave the other values empty.

### 4. Create your GitHub App

```sh
npm run github:setup
```

Open <http://localhost:4010> and follow its two steps. Choose only your `food-delivery-demo`. The page fills in the remaining values of `.env`.

### 5. Start Spawnr

```sh
npm run dev
```

The first start takes a few minutes, because it creates the local cluster. Wait for `Waiting for jobs` and leave the terminal open.

### 6. Open a PR

In a second terminal, in your `food-delivery-demo` folder:

```sh
git switch fix-coupon
git push -u origin fix-coupon
gh pr create --repo <your name>/food-delivery-demo --base main --head fix-coupon --title "Apply the coupon discount" --body "Test"
```

After about three minutes, the PR has a comment from Spawnr with two addresses.

### 7. Use the dashboard

Open <http://spawnr.localhost:5173> in **Chrome or Firefox**. Safari may not find this address. Sign in with GitHub, choose your project and then the PR. Now follow the order in [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md), from "0:30".

To stop, press Ctrl+C. `npm run cluster:stop` then frees the memory.

## If something does not work

| What you see | What to do |
| --- | --- |
| "Cannot connect to the Docker daemon" | Open Docker Desktop and wait until it runs |
| "port is already allocated" | Choose another `POSTGRES_PORT`, and change it in `DATABASE_URL` too |
| The PR stays at "Building" | Look at the PR's "Checks". Resolve merge conflicts, because GitHub does not build before that |
| No comment appears | Spawnr must be running when the PR is opened. Push another commit |
| The apps show no restaurants after a restart | Choose "Reset data" on the page of the PR |

## Use it with your own app

The app needs a frontend, a backend, a PostgreSQL database, a `spawnr.yml` and the build workflow. The rules are in section 4 of [docs/BUILD_SPEC.md](docs/BUILD_SPEC.md). Copy `spawnr.yml` and `.github/workflows/spawnr-build.yml` from the demo app.

## Tests

```sh
npm test               # API, dashboard and worker
npm run check          # types and style
npm run test:cluster   # two real copies in the local cluster
```

## Documents

- [docs/BUILD_SPEC.md](docs/BUILD_SPEC.md): what Spawnr must do
- [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md): decisions and their reasons
- [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md): the 3-minute demo
- [docs/FINAL_TESTING.md](docs/FINAL_TESTING.md): how to test everything
- [docs/STUDENT_TEST.md](docs/STUDENT_TEST.md): the test with students
- [docs/VIVA_NOTES.md](docs/VIVA_NOTES.md): explanations and likely questions

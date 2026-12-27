# Viva notes

Simple explanations of each milestone, with questions an examiner may ask.

## Milestone 2: Worker creates and deletes copies

### What it does

One command starts two complete versions of the demo app in Kubernetes: Before (`main`) and After (`fix-coupon`). Each has its own frontend, backend, database and address. Two more commands reset their data and delete them.

### Words to know

| Word | Meaning |
| --- | --- |
| Pod | One or more containers that run together |
| Namespace | A separate area in the cluster. Each copy has its own |
| Deployment | Keeps a pod running |
| Job | A pod that runs once and stops. We use it for migrations |
| Ingress | Connects a public address to the right service |
| Network policy | A firewall rule for pods |
| k3d | Runs k3s, a small Kubernetes, inside Docker |

### How `create` works

1. Read `spawnr.yml` and `seed.sql` from the Before commit and check them.
2. Delete old copies of the same PR.
3. For each copy: create the namespace with its memory limit and network policies, then start PostgreSQL.
4. Run the Before migrations and load the Before test data.
5. In After only, run the After migrations too.
6. Start the backend, then the frontend, then open the address and check that it answers.

### Where the code is

| File in `worker/src/spawnr_worker/` | Job |
| --- | --- |
| `cli.py` | Reads the command and prints the result |
| `copies.py` | The order of the steps |
| `manifests.py` | Describes the Kubernetes objects |
| `cluster.py` | The only file that talks to Kubernetes |
| `app_config.py` | Checks `spawnr.yml` |
| `source.py` | Reads files of an exact commit |
| `address.py` | Checks the public address |

### Likely questions

**Why does After also run the Before migrations first?**
Both databases must start with the same rows. The test data fits the Before structure. After then gets the PR's migrations on top, like a real database would when the PR is released. We tested this with a PR that adds two columns: only After got them, and both copies kept the same rows.

**How do you know that one copy cannot reach the other?**
A test tries to connect from each copy to the other one's database, backend and frontend, to the Kubernetes API and to the internet. All are blocked, while the copy's own database is reachable. We also removed the policies once, and the same connection then worked. So the policies are what blocks it.

**What stops the worker from deleting something else?**
It works only with the context `k3d-spawnr` at an address on this computer. It deletes only namespaces with the label `app.kubernetes.io/managed-by=spawnr`. It also sends the namespace's unique ID, so Kubernetes refuses if another namespace took the same name.

**Why can `delete` run twice?**
A namespace that is already gone counts as success. This matters later, when a job may be tried again after an error.

**What was the hardest problem?**
In the first real run, the After migration could not connect to a healthy database. A new pod must first be added to the network policies, and its traffic is refused until then. Each migration pod now waits until it can reach the database. We do not repeat failed migrations, because that would hide real mistakes.

**Why not just use Docker Compose twice?**
Kubernetes gives us network rules, memory limits and clean deletion per namespace, and the same code can later run on AWS.

**Is 256 MB per container enough?**
Yes for the demo app. The highest use we measured was about 100 MB, while running migrations.

**Why does reset stop the backend first?**
Otherwise somebody could save an order while the database is only half filled, and the copies would no longer start equal.

**Is the database password safe?**
Each copy gets a random one. It is kept in a Kubernetes Secret, removed from saved logs and deleted with the copy.

### Known limits

- Copies can still send DNS questions, which the spec allows. This could leak small amounts of data, so copies must hold test data only.
- The data is lost if the database pod is replaced. Reset brings the test data back.
- The test data file can be at most 1 MB.

## Milestone 3: GitHub connection

### What it does

Opening a PR on GitHub now starts both copies without any command. Spawnr writes one comment with both addresses and keeps it up to date. A new commit replaces After, and closing the PR deletes both copies.

### Words to know

| Word | Meaning |
| --- | --- |
| GitHub App | An account for a program, with only the permissions it needs |
| Webhook | A message that GitHub sends when something happens |
| Signature | Proof that a message comes from GitHub and was not changed |
| Job | One task in the `jobs` table, such as `create` or `delete` |
| Merge base | The commit where the PR branch left the main branch |
| smee.io | Passes webhooks on to a computer that GitHub cannot reach |

### The way of an event

1. A PR is opened. GitHub builds the images and tells the API about both.
2. The API checks the signature, saves the PR as `building` and answers at once.
3. When the build has finished, the API adds a `create` job.
4. The worker takes the job, asks GitHub for the merge base, reads `spawnr.yml` and starts both copies.
5. The worker edits the comment whenever the state of the PR changes.

### Where the code is

| File | Job |
| --- | --- |
| `api/src/webhooks/signature.ts` | Checks the signature |
| `api/src/webhooks/events.ts` | Decides what an event means, and ignores forks |
| `api/src/webhooks/handle-delivery.ts` | Changes the database in one transaction |
| `api/src/setup/` | The page that creates the GitHub App |
| `worker/src/spawnr_worker/store.py` | Takes and ends jobs in the database |
| `worker/src/spawnr_worker/runner.py` | Does the jobs, one by one |
| `worker/src/spawnr_worker/github.py` | Asks GitHub and writes the comment |

### Likely questions

**How do you know that an event really comes from GitHub?**
GitHub and Spawnr share a secret. GitHub uses it to calculate a signature (HMAC-SHA256) of the exact bytes it sends. We calculate it too and compare. Without the secret, nobody can make a valid one. The comparison always takes the same time, so an attacker cannot guess it step by step.

**Why does the API not create the copies itself?**
It takes about a minute, but GitHub waits only 10 seconds for an answer. Jobs also survive a restart, and only one program needs access to Kubernetes.

**Why is the queue a table and not Redis?**
We already have PostgreSQL. `FOR UPDATE SKIP LOCKED` lets a worker lock a job while others skip it. A unique index makes a second running job for the same PR impossible, even if the code has a mistake.

**What if GitHub sends an event twice?**
Every event has a delivery ID, which we save in the same transaction as the change. A repeat is ignored. If saving fails, the ID is not saved either, so the event can be sent again.

**What if two commits arrive quickly?**
Only the build of the newest commit adds a job. A job that is already running checks before each step whether its commit is still the newest, and stops if not.

**What if the PR closes while its copies are being created?**
The same check stops the job, and the delete job runs next. In our test everything was gone 35 seconds after closing.

**What if the worker crashes?**
Its job stays `running`. After 15 minutes it counts as a failed try and is taken again, up to three times. A worker that is stopped normally gives its job back at once.

**Why are PRs from forks ignored?**
Anyone can open one, so strangers could run their code on our server.

**Why does Before sometimes show another commit?**
Images exist only for commits that were built. If the merge base has none, we use the newest built commit on main and say so in the comment.

**Where are the keys?**
Only in `.env`, which Git ignores and only the owner can read. The setup page saves them there and never shows them. The worker gets tokens that last one hour and work for one repository.

**What was the hardest problem?**
A test PR stayed at "building" for ever. It had a merge conflict, and then GitHub neither starts the build nor sends an event. Spawnr cannot notice this, so the comment now mentions it.

### Known limits

- smee.io does not keep events. If the computer sleeps, they are lost and must be sent again from the App's settings.
- Anyone who knows the smee.io address can read the events. The demo repository is public, so they contain nothing secret.
- One worker does one job at a time, so a second PR waits until the first is ready.
- The limit of 3 PRs and the clean-up check come in milestone 6.

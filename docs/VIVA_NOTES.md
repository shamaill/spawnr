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

## Milestone 4: Dashboard with Before and After view

### What it does

A reviewer signs in with GitHub, chooses a PR and uses both versions of the app on one page. Every state of the copies has its own screen.

### Words to know

| Word | Meaning |
| --- | --- |
| iframe | A page shown inside another page. Each copy is in one |
| Cookie | A small text that the browser saves and sends back to the same address |
| Site | The part of an address that browsers use to decide which pages belong together |
| OAuth | Signing in through GitHub without giving us the password |
| Session | Remembers that a browser is signed in |
| Polling | Asking again and again. Our page asks every 3 seconds while something runs |

### Where the code is

| File | Job |
| --- | --- |
| `api/src/auth/` | Login, sessions and the check of every request |
| `api/src/github/access.ts` | Remembers for a minute whether a user has write access |
| `api/src/dashboard/actions.ts` | Decides whether a button may be used, and adds the job |
| `dashboard/src/pages/PullRequest.tsx` | The main page |
| `dashboard/src/components/Copies.tsx` | Both apps, in columns or tabs |

### Likely questions

**What was the hardest problem?**
In our first test, the app appeared in the page but the cart stayed empty. The browser saw the dashboard and the copy as different sites and did not send the cart's cookie. Now all addresses end in `spawnr.localhost`, so they are one site. The app itself did not need a change.

**How does the login work?**
GitHub asks the user and sends them back with a code that works once. The API exchanges it for the user's name and ID. Then it creates a random token for the browser and saves only its hash.

**Why save only a hash?**
A hash cannot be turned back into the token. If somebody copied our database, they could not sign in with it.

**Who can open a project?**
Only users with write access to the repository. The API asks GitHub on every request, but uses an answer for one minute.

**A copy runs code from a PR. Can it press buttons in Spawnr?**
No. The browser adds the address of the sender to every such request, and a page cannot change that. The API accepts changes only from the dashboard's own address. A copy also never receives the login cookie.

**Why polling and not WebSockets?**
It is simpler and a delay of 3 seconds does not matter, because the jobs take about a minute.

**Can the API start copies now?**
No. A button only adds a job to the database. Only the worker talks to Kubernetes.

### Known limits

- After somebody loses access on GitHub, the page works for one more minute, or up to an hour if GitHub cannot be reached.
- The cart is a cookie in the browser. A reset restores the database but does not empty the cart.

## Milestone 5: Database changes view

### What it does

"Compare now" reads both databases and lists what is different: rows, values and the structure. "Reset data" gives both copies the same fresh test data.

### How a comparison works

1. The button adds a `compare` job. The worker takes it.
2. In each copy, the worker runs `psql` inside the database pod and reads the structure and all rows.
3. It matches the rows by primary key and compares the values.
4. It leaves out the columns in `ignore_columns`, such as times, because they always differ.
5. It saves the result as JSON, and the page shows it.

### Where the code is

| File | Job |
| --- | --- |
| `worker/src/spawnr_worker/snapshot.py` | Reads one database |
| `worker/src/spawnr_worker/comparison.py` | Finds the differences. It needs no database, so it is easy to test |
| `dashboard/src/components/Changes.tsx` | Shows the result |

### Likely questions

**Why does Spawnr not say which version is right?**
It cannot know what the developer wanted. A lower total can be a fix or a bug. It shows the difference, and a person decides.

**How are rows matched?**
By primary key. Both databases start equal and give out the same IDs, so order 1 in Before belongs to order 1 in After. This works only if the reviewer does the same actions in the same order, and the page says so.

**Why are all values read as text?**
Then nothing is rounded on the way, and every type works in the same way. Numbers are compared with exact decimals.

**How do you show the difference between NULL and an empty text?**
With words: "NULL", "empty text" and "no row". Otherwise all three would look like an empty cell.

**What happens with very large tables?**
The page shows at most 500 differences per table and says that there are more. The worker still reads all rows, which is fine for test data but not for millions of rows.

**Could a PR attack the comparison with a strange table name?**
Names of tables and columns come from the PR, so we treat them as outside input. The library `psycopg` quotes them. The transaction is also read-only, and a test uses such a name.

**What if an order is saved during the comparison?**
Each database is read in one transaction that sees a single moment, so the result is consistent inside each copy.

**What was the hardest problem?**
A test with exactly 501 differences showed that our code lost the last one and did not say that there were more. We corrected the code, not the test.

**How do you know that the result is right?**
All ten cases from our spec have known answers and run on a real PostgreSQL. Another test starts two real copies, places the coupon order in both and expects exactly one changed row.

### Known limits

- Random IDs or a different order of actions make equal rows look different.
- Tables without a primary key are not compared. The page names them.

## Milestone 6: AWS

### What it does

Spawnr runs on one server on the internet. It gets events directly from GitHub, every copy has an HTTPS address that works for everybody, at most 3 PRs run at the same time, and unused copies are deleted.

### Words to know

| Word | Meaning |
| --- | --- |
| EC2 | Rents a server from AWS by the hour |
| Fixed IP | An address that stays the same when the server is stopped |
| CloudFormation | Creates everything on AWS that one file describes |
| k3s | A small Kubernetes. The same program that k3d runs on the Mac |
| Traefik | The web server in k3s. It sends each address to the right copy |
| Let's Encrypt | Gives free HTTPS certificates |
| HTTP-01 | Let's Encrypt opens a secret page at our address, to check that it is ours |
| nip.io | Turns a name with an IP address in it into that IP address |
| Systems Manager | Runs commands on the server without SSH |

### Where the code is

| File | Job |
| --- | --- |
| `deploy/aws/stack.yaml` | Server, disk, fixed IP, firewall, role and budget |
| `scripts/aws.sh` | All AWS commands. Checks the account first |
| `deploy/server/deploy.sh` | Installs k3s and starts Spawnr |
| `deploy/kubernetes/worker.yaml` | What the worker may do in Kubernetes |
| `worker/src/spawnr_worker/cleanup.py` | The clean-up check |
| `worker/src/spawnr_worker/store.py` | `take_job` holds back a fourth PR |

### Likely questions

**How does the limit of 3 PRs work?**
Before the worker takes a job that starts copies, it counts the PRs that really have copies in the cluster. With three, it leaves the job in the queue. When a place is free, it takes the oldest one.

**Why count in the cluster and not in the database?**
Copies that failed still use memory, but their status is not "ready". The cluster always knows the truth.

**What does the clean-up check do?**
Every 2 minutes it looks for three things: copies of closed PRs, copies that nobody used for 24 hours, and copies without a PR. It also asks GitHub which PRs are open, because an event can be lost.

**Why does the server have an Intel processor, but the Mac an ARM one?**
The Intel server is the one with 8 GB that the AWS Free plan allows. GitHub builds each image twice and puts both under one name. Docker and Kubernetes choose the right one.

**Why not build both on one machine?**
It would have to imitate the other processor, which is many times slower. GitHub has runners of both types.

**How do you get HTTPS without a domain?**
nip.io gives us a name for our IP address. Traefik then asks Let's Encrypt for a certificate for each address, and keeps it on the disk.

**Can somebody attack the server?**
Only ports 80 and 443 are open. There is no SSH. Commands go through Systems Manager and need our AWS login. The copies cannot reach the internet, Spawnr's own database, or the AWS access of the server.

**Where are the secrets?**
Encrypted in AWS Parameter Store, and in a Kubernetes Secret on the server. They are never in Git or in an image.

**Is one server not a risk?**
Yes. If it fails, Spawnr stops. For a student project with test data that is acceptable. A company would use several servers and a managed database.

**What does it cost?**
About $3.10 for each full day, paid with free credits. We stop the server when nobody uses it.

**What was the hardest problem?**
On the server, the API did not start, although the same image worked on the Mac. Kubernetes sets variables for every service, and for a service named "api" it created `API_PORT`, which is also the name of our own setting. We switched this feature off.

**Did you reach your targets?**
Measured on AWS on 27 December 2026: both copies were ready 71 seconds after the job started (target: 5 minutes after the build). The copies of a closed PR were gone 25 seconds after the event (target: 5 minutes). With three PRs, the server used 1.8 of its 8 GB of memory.

### Known limits

- While the server is stopped, it misses events. Closed PRs are noticed after the start, new commits are not.
- nip.io is a free service of somebody else. If it fails, the addresses do not work.
- Anyone who knows the address of a copy can open it. It holds only test data.
- One worker does one job at a time, so several PRs start one after the other.

## Milestone 7: Student test

### Likely questions

**How did you test whether Spawnr is useful?**
Use only your real results from `docs/STUDENT_TEST.md` here. Until then, say honestly that the test is prepared but not done.

**Why do half of the testers use Spawnr for other PRs?**
Then every PR is reviewed with and without Spawnr. Otherwise we could not say whether a bug was found because of Spawnr or because that PR was easier.

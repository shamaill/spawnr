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

# Spawnr on AWS

One server runs everything: k3s (a small Kubernetes), Spawnr itself, its database and the copies of at most 3 PRs. Run every command from the project folder.

## What it costs

Prices for Sydney (`ap-southeast-2`), read from AWS on 27 December 2026:

| Part | Price | Also while stopped |
| --- | --- | --- |
| Server `m7i-flex.large` | $0.1197 per hour | no |
| Fixed IP | $0.005 per hour | yes |
| Disk, 30 GB | $0.096 per GB and month | yes |

Running all day costs about $3.10, so $100 of credits last about a month. While stopped, it costs about $6.50 a month. **Stop the server when nobody uses it.**

The budget `spawnr` sends an email at $10 and $20 a month. It is only a warning and stops nothing. It does not subtract the credits, because otherwise the cost would always look like 0.

## Every day

```sh
npm run aws:start     # starts the server and waits until the page answers
npm run aws:status    # state of the server and remaining credits
npm run aws:stop      # stops the server; the data and the address stay
```

If a command says that the AWS login has ended, run `aws login --profile spawnr`.

The copies and their orders are still there after a start. After 24 hours without use, the clean-up check deletes them.

**While the server is stopped, it misses the events from GitHub.** After a start:

- The clean-up check deletes the copies of PRs that were closed meanwhile.
- New PRs and new commits are not noticed. On GitHub, open Settings > Developer settings > GitHub Apps > the App whose name starts with `Spawnr-AWS` > Advanced, and send the missed `pull_request` event again. Then do the same with the `workflow_run` event marked `completed`. Or push another commit.

## First installation

You need the AWS CLI with the profile `spawnr`, and the setup from the main `README.md`. The scripts refuse every account except `636743197981`. To use another account, change `ACCOUNT` in `scripts/aws.sh`.

1. `npm run aws:create` creates the server, its disk, fixed IP, role, firewall and budget. It writes the main address and a random database password to `.env.aws`.
2. `npm run aws:github` opens a page on <http://localhost:4010> that creates a second GitHub App, only for this server. Follow its two steps. The local App does not change.
3. Push your commit to `main` and wait until the workflow "Spawnr images" has finished.
4. `npm run aws:deploy` installs k3s and starts Spawnr. The first time takes a few minutes.

## A new version

Push to `main`, wait for the workflow "Spawnr images", then run `npm run aws:deploy`. Older version: `npm run aws:deploy -- <commit>`. This does not undo database migrations.

## A real domain

The main address is the setting `SPAWNR_BASE_URL` in `.env.aws`. The dashboard uses it directly, and each copy adds its own name in front. These steps have not been tried yet, because there is no domain. For `spawnr.example.com`:

1. At your domain provider, create two `A` records with the fixed IP: `spawnr` and `*.spawnr`.
2. Set `SPAWNR_BASE_URL=https://spawnr.example.com` in `.env.aws`.
3. In the settings of the `Spawnr-AWS` App on GitHub, change the webhook URL to `https://spawnr.example.com/api/webhooks/github` and the callback URL to `https://spawnr.example.com/api/auth/github/callback`.
4. Run `npm run aws:deploy`. On the page of each PR, choose "Delete both copies" and then "Start again".

## How it works

- **Address:** nip.io turns `anything.16-179-232-132.nip.io` into the IP address in the name. No domain is needed.
- **HTTPS:** Traefik, the web server in k3s, asks Let's Encrypt for one certificate for each address. Let's Encrypt checks the address through port 80 (HTTP-01). The certificates are kept on the disk, so a PR that starts again needs no new one.
- **No SSH:** only ports 80 and 443 are open. Commands reach the server through AWS Systems Manager.
- **Secrets:** `npm run aws:deploy` stores the values of `.env.aws` encrypted in Parameter Store. The server reads them from there into a Kubernetes Secret.

| Folder | Content |
| --- | --- |
| `aws/stack.yaml` | Everything that is created on AWS |
| `images/` | How Spawnr's own images are built |
| `kubernetes/` | Spawnr's programs, and what the worker may do |
| `server/deploy.sh` | Runs on the server during a deployment |

## When something goes wrong

```sh
scripts/aws.sh run "kubectl get pods -A"
scripts/aws.sh run "kubectl -n spawnr logs deployment/worker --tail 50"
scripts/aws.sh run "kubectl -n spawnr logs deployment/api -c api --tail 50"
```

## Delete everything

**This also deletes Spawnr's database.** It cannot be undone.

```sh
aws cloudformation delete-stack --stack-name spawnr --profile spawnr --region ap-southeast-2
```

The settings in Parameter Store cost nothing and stay. Delete the names that start with `/spawnr/` in the AWS console, and the `Spawnr-AWS` App on GitHub.

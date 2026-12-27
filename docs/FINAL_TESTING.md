# Final testing

Steps to check the project yourself. Run every command from the `spawnr` folder.

## Milestone 2: Worker creates and deletes copies

You need Docker Desktop, k3d, the demo app at `~/Downloads/food-delivery-demo`, and Chrome or Firefox. Close programs you do not need, because this computer has only 8 GB of memory.

### 1. Prepare

```sh
npm run cluster:create
DEMO=~/Downloads/food-delivery-demo
npm run images:load -- shamaill/food-delivery-demo $DEMO main fix-coupon
BEFORE=$(git -C $DEMO rev-parse main)
AFTER=$(git -C $DEMO rev-parse fix-coupon)
```

Use the same terminal for all steps, because it remembers `BEFORE` and `AFTER`.

### 2. Create both copies

```sh
npm run worker -- create --repo shamaill/food-delivery-demo --pr 1 --before $BEFORE --after $AFTER --clone $DEMO
```

Expected: after about a minute it prints one Before and one After address.

### 3. See the difference

Do this in both addresses: open Karachi Biryani House, add Family Biryani (Rs 1,000) once, open the cart, apply `SAVE10` and place the order.

Expected on the Orders page: total 1,000 in Before and 900 in After.

### 4. Reset

Run the command from step 2 with `reset` instead of `create`. Then reload both Orders pages.

Expected: both are empty again.

### 5. Delete twice

```sh
npm run worker -- delete --repo shamaill/food-delivery-demo --pr 1
npm run worker -- delete --repo shamaill/food-delivery-demo --pr 1
kubectl --kubeconfig .local/kubeconfig.yaml get namespaces
```

Expected: the second delete says "Nothing to delete" and gives no error. No namespace starts with `spawnr-`.

### 6. The worker refuses another cluster

```sh
SPAWNR_KUBECONFIG=~/.kube/config npm run worker -- delete --repo shamaill/food-delivery-demo --pr 1
```

Expected, when your normal context is minikube: `Refused: the Kubernetes context is "minikube"`.

### 7. Automatic tests

```sh
npm run test:worker
npm run test:cluster
```

The second command also proves that one copy cannot reach the other, and prints the memory use.

### 8. Free the memory

```sh
npm run cluster:stop
```

## Milestone 3: GitHub connection

The GitHub App is already created and installed on this computer. On another computer, run `npm run github:setup`, open <http://localhost:4010> and follow its two steps.

The demo PR is <https://github.com/shamaill/food-delivery-demo/pull/1>. **Never merge or close it.**

### 1. Start Spawnr

```sh
npm run dev
```

Expected: `API is running`, `Connected to smee.io` and `Waiting for jobs`. Keep this terminal open and the Mac awake, because events that arrive meanwhile are lost.

### 2. Open a PR

Use a temporary PR. In a second terminal:

```sh
cd ~/Downloads/food-delivery-demo
git switch -c temp/final-test main
echo one > TEMPORARY.md
git add TEMPORARY.md
git commit -m "Temporary commit 1"
git push -u origin temp/final-test
gh pr create --base main --title "Temporary test" --body "Will be closed, not merged."
```

Expected: one Spawnr comment appears. It changes from Building to Starting to two addresses, about two minutes after the PR was opened. Open both in Chrome or Firefox.

### 3. Push a new commit

Place an order in both copies first. Then:

```sh
echo two > TEMPORARY.md
git commit -am "Temporary commit 2"
git push
```

Expected: the same comment is edited and After shows the new commit. Both Orders pages are empty again.

### 4. Close the PR

```sh
gh pr close temp/final-test --delete-branch
kubectl --kubeconfig ~/Downloads/Spawnr/.local/kubeconfig.yaml get namespaces
```

Expected: after about a minute the comment says that both copies are deleted, and only the namespaces of PR 1 are left.

### 5. A wrong signature is refused

```sh
curl -i -X POST http://localhost:4000/api/webhooks/github -H 'X-Hub-Signature-256: sha256=wrong' -d '{}'
```

Expected: `401 Unauthorized`.

### 6. A PR from a fork is ignored

This needs a second GitHub account. Fork the demo app there and open a PR from the fork.

Expected: the API prints `Ignored: The PR comes from a fork.` There is no comment and no copy.

### 7. Automatic tests

```sh
cd ~/Downloads/Spawnr
npm test
npm run check
```

## Milestone 4: Dashboard

Start everything with `npm run demo` and wait for `[demo] Ready`. Use Chrome.

### 1. Sign in

Open <http://spawnr.localhost:5173> and choose the button to sign in with GitHub. **This is the only step that could not be tested automatically, because it needs your GitHub login.**

Expected: GitHub asks once for permission. Then you see your projects.

### 2. Open the PR

Choose `food-delivery-demo`, then PR 1.

Expected: Before on the left and After on the right, each with the working app.

### 3. Place an order in both copies

Follow 0:30 in `docs/DEMO_SCRIPT.md`.

Expected: total Rs 1,000 in Before and Rs 900 in After.

### 4. Delete and start again

Choose **Delete both copies** at the bottom, then **Start again**.

Expected: clear screens for deleting, deleted and starting. After about a minute both apps are back.

### 5. A narrow window

Make the window narrow.

Expected: two tabs, Before and After, instead of two columns.

### 6. Without a login

Open <http://spawnr.localhost:5173/#/prs/1> in an incognito window.

Expected: only the login page.

## Milestone 5: Database changes

### 1. The coupon example

Follow `docs/DEMO_SCRIPT.md` from the beginning.

Expected: one row in the table `orders`, with total 1000 and 900, and discount 0 and 100.

### 2. No differences

Choose **Reset data**. When both apps are back, choose **Compare now**.

Expected: "No differences found."

### 3. A row on one side only

Place an order only in After and compare.

Expected: the rows of this order "exist only in After", and the cells of Before say "no row".

### 4. Automatic tests

```sh
npm test
npm run check
```

The ten cases from the spec are in `worker/tests/test_comparison.py`. `npm run test:cluster` also compares two real copies. Delete the copies of PR 1 on the page first, and start them again afterwards.

## Milestone 6: AWS

This uses AWS credits. Run `npm run aws:stop` at the end.

### 1. Start the server

```sh
npm run aws:start
npm run aws:status
```

Expected: `Spawnr runs at https://spawnr.16-179-232-132.nip.io`, then the state `running` and the remaining credits.

### 2. Sign in

Open that address in any browser and sign in with GitHub. **Only you can test this step.**

Expected: a lock next to the address, then your project with all PRs.

### 3. The coupon example

Open PR 1. If its copies are deleted, choose **Start again**. Then follow 0:30 in `docs/DEMO_SCRIPT.md`.

Expected: the same result as on the Mac, total 1000 and 900. It also works on a phone.

### 4. Three run, the fourth waits

On the pages of PR 3 and PR 4, choose **Start again**. Then do the same for PR 5.

Expected: PR 5 shows "Waiting for a free place". Choose **Delete both copies** on the page of PR 3. PR 5 then starts by itself.

### 5. Unused copies are removed

The easy way is to leave a PR alone for a day. Its page then says "Both copies are deleted", and "Start again" works.

### 6. Only the web is open

```sh
nc -z -G 5 16.179.232.132 22 && echo open || echo closed
```

Expected: `closed`. SSH is not reachable.

### 7. Stop

```sh
npm run aws:stop
```

## Milestone 7: Student test

Follow `docs/STUDENT_TEST.md`. This needs other people.

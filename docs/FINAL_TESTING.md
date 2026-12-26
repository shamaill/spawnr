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

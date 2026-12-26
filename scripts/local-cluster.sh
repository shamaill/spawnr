#!/bin/sh
# Creates or deletes the local k3d cluster "spawnr". It never touches any other
# cluster, and it does not change ~/.kube/config: the access file is kept in
# .local/, so the current context of your other projects stays as it is.
set -eu

CLUSTER=spawnr
WEB_PORT=8090
KUBECONFIG_FILE="$(dirname "$0")/../.local/kubeconfig.yaml"

cluster_exists() {
  k3d cluster list --no-headers | awk '{print $1}' | grep -qx "$CLUSTER"
}

save_kubeconfig() {
  mkdir -p "$(dirname "$KUBECONFIG_FILE")"
  # The file gives full access to the cluster, so only you may read it.
  (umask 077 && k3d kubeconfig get "$CLUSTER" > "$KUBECONFIG_FILE")
}

case "${1:-}" in
  create)
    if cluster_exists; then
      k3d cluster start "$CLUSTER" --wait
    else
      # 127.0.0.1 keeps the cluster closed to other computers on the network.
      # Spawnr needs neither disabled part, and memory on this computer is tight.
      k3d cluster create "$CLUSTER" \
        --servers 1 --agents 0 \
        --api-port 127.0.0.1:6550 \
        --port "127.0.0.1:${WEB_PORT}:80@loadbalancer" \
        --k3s-arg "--disable=metrics-server@server:0" \
        --k3s-arg "--disable=local-storage@server:0" \
        --kubeconfig-update-default=false \
        --timeout 300s
    fi
    save_kubeconfig
    ;;
  stop)
    k3d cluster stop "$CLUSTER"
    ;;
  delete)
    k3d cluster delete "$CLUSTER"
    rm -f "$KUBECONFIG_FILE"
    ;;
  *)
    echo "Usage: $0 create|stop|delete" >&2
    exit 2
    ;;
esac

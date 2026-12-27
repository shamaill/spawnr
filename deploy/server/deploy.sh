#!/bin/sh
# Runs on the server, started by scripts/aws.sh. Installs k3s if it is missing, then
# starts one version of Spawnr. It can be run again at any time.
set -eu

COMMIT=$1
K3S_VERSION=v1.35.12+k3s1
export AWS_REGION=ap-southeast-2 AWS_PAGER="" HOME=/root
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
cd "$(dirname "$0")/../kubernetes"

if ! command -v aws > /dev/null; then
  snap install aws-cli --classic
fi
export PATH="$PATH:/snap/bin"

# k3s applies every file in this folder itself, also after a restart.
mkdir -p /var/lib/rancher/k3s/server/manifests
cp traefik.yaml /var/lib/rancher/k3s/server/manifests/spawnr-traefik.yaml

if ! k3s --version 2> /dev/null | grep -qF "$K3S_VERSION"; then
  curl -fsSL https://get.k3s.io -o /tmp/k3s-install.sh
  # Spawnr does not use the metrics server.
  INSTALL_K3S_VERSION=$K3S_VERSION sh /tmp/k3s-install.sh --disable=metrics-server
fi
until kubectl get nodes 2> /dev/null | grep -qw Ready; do sleep 2; done

read_setting() {
  aws ssm get-parameter --name "/spawnr/$1" --with-decryption --query Parameter.Value --output text
}

# /run is kept in memory only, so the secrets are never written to the disk here.
umask 077
FILE=$(mktemp /run/spawnr.XXXXXX)
trap 'rm -f "$FILE"' EXIT
BASE_URL=$(read_setting SPAWNR_BASE_URL)
PASSWORD=$(read_setting POSTGRES_PASSWORD)
{
  echo "SPAWNR_BASE_URL=$BASE_URL"
  # The dashboard has the main address, and each copy adds its own name in front.
  echo "DASHBOARD_URL=$BASE_URL"
  echo "POSTGRES_PASSWORD=$PASSWORD"
  echo "DATABASE_URL=postgres://spawnr:$PASSWORD@postgres:5432/spawnr"
  for name in GITHUB_APP_ID GITHUB_APP_PRIVATE_KEY_BASE64 GITHUB_WEBHOOK_SECRET \
    GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET; do
    value=$(read_setting "$name")
    echo "$name=$value"
  done
} > "$FILE"

HOST=${BASE_URL#https://}
SETTINGS_HASH=$(sha256sum "$FILE" | cut -c 1-32)
apply() {
  sed -e "s|\$COMMIT|$COMMIT|g" -e "s|\$HOST|$HOST|g" -e "s|\$SETTINGS_HASH|\"$SETTINGS_HASH\"|g" \
    "$1" | kubectl apply -f -
}

wait_for() {
  if ! kubectl rollout status "$1" --namespace spawnr --timeout 240s; then
    kubectl logs "$1" --namespace spawnr --all-containers --tail 30 >&2
    exit 1
  fi
}

apply base.yaml
kubectl create secret generic settings --namespace spawnr --from-env-file="$FILE" \
  --dry-run=client --output yaml | kubectl apply -f -
wait_for statefulset/postgres
apply api.yaml
wait_for deployment/api
kubectl exec --namespace spawnr deployment/api -- node api/dist/setup/save-installed.js
apply worker.yaml
wait_for deployment/worker
echo "Spawnr $COMMIT runs at $BASE_URL"

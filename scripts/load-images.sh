#!/bin/sh
# Builds the demo app's images from exact commits and loads them into the local
# cluster. GitHub Actions does this job from milestone 3 on.
#
# "git archive" reads a commit from Git's own storage, so the branch and the
# files that are checked out in the clone are neither used nor changed.
set -eu

if [ "$#" -lt 3 ]; then
  echo "Usage: $0 <owner/repository> <path to the clone> <commit> [<commit> ...]" >&2
  exit 2
fi

CLUSTER=spawnr
NODE=k3d-spawnr-server-0
PLATFORM="linux/$(docker version --format '{{.Server.Arch}}')"
POSTGRES_IMAGE=postgres:17-alpine
# Image names must be lower case, but GitHub names can have capitals.
REPOSITORY=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
CLONE=$2
shift 2

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

is_in_cluster() {
  docker exec "$NODE" crictl inspecti --quiet "$1" > /dev/null 2>&1
}

load_image() {
  # Only this computer's platform. Images from Docker Hub list many platforms,
  # and the import fails for those that were never downloaded.
  docker save --platform "$PLATFORM" --output "$WORK/image.tar" "$1"
  k3d image import --cluster "$CLUSTER" "$WORK/image.tar"
  # k3d can report success after a failed import, so ask the cluster itself.
  if ! is_in_cluster "$1"; then
    echo "The image is not in the cluster: $1" >&2
    exit 1
  fi
}

if ! is_in_cluster "$POSTGRES_IMAGE"; then
  docker image inspect "$POSTGRES_IMAGE" > /dev/null 2>&1 || docker pull "$POSTGRES_IMAGE"
  load_image "$POSTGRES_IMAGE"
fi

for revision in "$@"; do
  commit=$(git -C "$CLONE" rev-parse --verify --end-of-options "${revision}^{commit}")
  for service in frontend backend; do
    image="ghcr.io/${REPOSITORY}-${service}:${commit}"
    # The tag is the commit, so an image that is already there is the right one.
    if is_in_cluster "$image"; then
      echo "Already in the cluster: ${image}"
      continue
    fi
    echo "Building ${image}"
    # A file instead of a pipe, because sh ignores errors on the left of a pipe.
    git -C "$CLONE" archive --output="$WORK/source.tar" "${commit}:${service}"
    docker build --quiet --platform "$PLATFORM" --tag "$image" - < "$WORK/source.tar"
    load_image "$image"
  done
done

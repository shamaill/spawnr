#!/bin/sh
# Creates, updates, starts and stops Spawnr's server on AWS. It only ever uses the
# profile, account and region below. See deploy/README.md.
set -eu

ACCOUNT=636743197981
STACK=spawnr
SETTINGS=.env.aws
export AWS_PROFILE=spawnr AWS_REGION=ap-southeast-2 AWS_PAGER=""
# These would silently win over the profile.
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_DEFAULT_REGION

cd "$(dirname "$0")/.."

fail() {
  echo "$1" >&2
  exit 1
}

check_account() {
  account=$(aws sts get-caller-identity --query Account --output text) ||
    fail "The AWS login has ended. Run: aws login --profile spawnr"
  [ "$account" = "$ACCOUNT" ] || fail "Refused: this is account $account, not $ACCOUNT."
}

read_output() {
  aws cloudformation describe-stacks --stack-name "$STACK" --output text \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue"
}

read_setting() {
  sed -n "s/^$1=//p" "$SETTINGS"
}

server_state() {
  aws ec2 describe-instances --instance-ids "$1" --output text \
    --query 'Reservations[0].Instances[0].State.Name'
}

# Runs one line on the server through Systems Manager. It must not contain double
# quotes, because it becomes part of a JSON text.
run_on_server() {
  id=$(aws ssm send-command --instance-ids "$(read_output ServerId)" \
    --document-name AWS-RunShellScript \
    --parameters "{\"commands\":[\"$1\"],\"executionTimeout\":[\"1800\"]}" \
    --query Command.CommandId --output text)
  status=Pending
  while [ "$status" = Pending ] || [ "$status" = InProgress ] || [ "$status" = Delayed ]; do
    sleep 3
    status=$(aws ssm list-command-invocations --command-id "$id" --output text \
      --query 'CommandInvocations[0].Status')
    # The answer is "None" for a moment, until the server knows the command.
    [ "$status" != None ] || status=Pending
  done
  aws ssm get-command-invocation --command-id "$id" \
    --instance-id "$(read_output ServerId)" --output text \
    --query '[StandardOutputContent, StandardErrorContent]'
  [ "$status" = Success ] || fail "The command on the server ended with: $status"
}

create() {
  email=$(aws organizations describe-organization --output text \
    --query Organization.MasterAccountEmail)
  aws cloudformation deploy --stack-name "$STACK" --template-file deploy/aws/stack.yaml \
    --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset \
    --parameter-overrides "AlertEmail=${SPAWNR_ALERT_EMAIL:-$email}"
  address=$(read_output Address)
  if [ ! -f "$SETTINGS" ]; then
    name="spawnr.$(printf '%s' "$address" | tr . -).nip.io"
    # Only you may read it. The file must exist before the password goes into it.
    (umask 077 && : > "$SETTINGS")
    {
      echo "# Settings of Spawnr on AWS. Never commit this file."
      echo "# The main address. Change it here to use a real domain. See deploy/README.md."
      echo "SPAWNR_BASE_URL=https://$name"
      echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
    } > "$SETTINGS"
  fi
  echo "The server has the address $address."
  echo "Main address: $(read_setting SPAWNR_BASE_URL)"
}

# The values travel through standard input, so they are not visible in the list of
# running programs. Parameter Store keeps them encrypted.
save_settings() {
  for name in SPAWNR_BASE_URL POSTGRES_PASSWORD GITHUB_APP_ID GITHUB_APP_PRIVATE_KEY_BASE64 \
    GITHUB_WEBHOOK_SECRET GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET; do
    value=$(read_setting "$name")
    [ -n "$value" ] || fail "$name is missing in $SETTINGS. See deploy/README.md."
    printf '%s' "$value" | aws ssm put-parameter --name "/spawnr/$name" --type SecureString \
      --overwrite --value file:///dev/stdin > /dev/null
  done
}

deploy() {
  commit=$(git rev-parse --verify "${1:-HEAD}^{commit}")
  [ -n "$(git branch --remotes --contains "$commit")" ] ||
    fail "Push commit $commit to GitHub first. The server gets its files from there."
  save_settings
  source="https://codeload.github.com/shamaill/spawnr/tar.gz/$commit"
  run_on_server "set -e; rm -rf /opt/spawnr; mkdir -p /opt/spawnr; curl -fsSL $source -o /tmp/spawnr.tgz; tar -xzf /tmp/spawnr.tgz -C /opt/spawnr --strip-components=1; sh /opt/spawnr/deploy/server/deploy.sh $commit"
}

wait_for_page() {
  address=$(read_setting SPAWNR_BASE_URL)
  tries=0
  until curl -fsS --max-time 5 -o /dev/null "$address/api/health" 2> /dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || fail "The server runs, but $address does not answer."
    sleep 5
  done
  echo "Spawnr runs at $address"
}

command=${1:-}
[ "$#" -eq 0 ] || shift
case "$command" in
  create | deploy | start | stop | status | run) check_account ;;
  *)
    echo "Usage: $0 create|deploy [commit]|start|stop|status|run <command>" >&2
    exit 2
    ;;
esac

case "$command" in
  create) create ;;
  deploy) deploy "$@" ;;
  start)
    server=$(read_output ServerId)
    aws ec2 start-instances --instance-ids "$server" > /dev/null
    aws ec2 wait instance-running --instance-ids "$server"
    wait_for_page
    ;;
  stop)
    server=$(read_output ServerId)
    aws ec2 stop-instances --instance-ids "$server" > /dev/null
    aws ec2 wait instance-stopped --instance-ids "$server"
    echo "The server is stopped. Only its disk and its fixed IP still use credits."
    ;;
  status)
    echo "Server:  $(server_state "$(read_output ServerId)")"
    echo "Address: $(read_setting SPAWNR_BASE_URL)"
    aws freetier get-account-plan-state --region us-east-1 --output text \
      --query "join('', ['Credits: \$', to_string(accountPlanRemainingCredits.amount), ' left'])"
    ;;
  run) run_on_server "$*" ;;
esac

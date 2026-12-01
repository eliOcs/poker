#!/usr/bin/env bash
set -euo pipefail

TF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TF_DIR/../.." && pwd)"

require_run_id() {
  [[ "${1:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || { echo "Invalid run_id: '${1:-}'" >&2; exit 1; }
}
read_tf_outputs() {
  local raw
  raw="$(terraform -chdir="$TF_DIR" output -json)"
  eval "$(python3 -c 'import json, shlex, sys; d = json.load(sys.stdin); [print("TF_" + k.upper() + "=" + shlex.quote("" if d.get(k, {}).get("value") is None else str(d[k]["value"]))) for k in ("bucket_name", "aws_profile", "aws_region", "instance_id")]' <<< "$raw")"
}
load_aws_env() {
  read_tf_outputs
  BUCKET="$TF_BUCKET_NAME"; AWS_PROFILE="$TF_AWS_PROFILE"; AWS_REGION="$TF_AWS_REGION"; INSTANCE_ID="$TF_INSTANCE_ID"
  [ -n "$BUCKET" ] || { echo "Stack not initialized; run: $0 init && terraform -chdir=$TF_DIR apply -var='instance_enabled=false'" >&2; exit 1; }
}
aws_cmd() { aws --profile "$AWS_PROFILE" --region "$AWS_REGION" "$@"; }
ssm_run() {
  local cmd_id
  cmd_id="$(aws_cmd ssm send-command --instance-ids "$INSTANCE_ID" --document-name AWS-RunShellScript --parameters "$(python3 -c 'import json, sys; print(json.dumps({"commands": [sys.argv[1]]}))' "$1")" --query 'Command.CommandId' --output text)"
  aws_cmd ssm wait command-executed --command-id "$cmd_id" --instance-id "$INSTANCE_ID"
}

sync_code() {
  load_aws_env
  local tmp_tar
  tmp_tar="$(mktemp /tmp/bot-trainer-XXXXXX.tar.gz)"
  trap 'rm -f "$tmp_tar"' RETURN
  tar -czf "$tmp_tar" -C "$REPO_ROOT" \
    --exclude='__pycache__' --exclude='*.pyc' --exclude='*.so' \
    bot-trainer/src bot-trainer/pyproject.toml bot-trainer/uv.lock src/backend/learn-ranges.json
  aws_cmd s3 cp "$tmp_tar" "s3://$BUCKET/code/bot-trainer.tar.gz"
}

cmd="${1:-help}"
shift || true

case "$cmd" in
  init) terraform -chdir="$TF_DIR" init ;;
  sync-code) sync_code ;;
  start)
    RUN_ID="${1:-}"; require_run_id "$RUN_ID"; shift
    [ "${1:-}" = "--" ] && shift
    [ $# -gt 0 ] || { echo "Usage: $0 start <run_id> -- <deepcfr train args...>" >&2; exit 1; }
    for arg in "$@"; do
      case "${arg%%=*}" in
        --ou*|--au*|--resu*|--save-s*)
          echo "Managed automatically by the AWS runner; omit $arg" >&2; exit 1 ;;
      esac
    done
    read_tf_outputs
    [ -n "$TF_BUCKET_NAME" ] || terraform -chdir="$TF_DIR" apply -var="instance_enabled=false"
    sync_code
    tmp_args="$(mktemp /tmp/train-args-XXXXXX.txt)"
    trap 'rm -f "$tmp_args"' EXIT
    printf '%s\n' "$@" > "$tmp_args"
    aws_cmd s3 cp "$tmp_args" "s3://$BUCKET/runs/$RUN_ID/train_args.txt"
    terraform -chdir="$TF_DIR" apply -var="instance_enabled=true" -var="run_id=$RUN_ID"
    ;;
  resume)
    RUN_ID="${1:-}"; require_run_id "$RUN_ID"
    load_aws_env
    aws_cmd s3 ls "s3://$BUCKET/runs/$RUN_ID/train_args.txt" >/dev/null
    sync_code
    PREV_ID="$INSTANCE_ID"
    terraform -chdir="$TF_DIR" apply -var="instance_enabled=true" -var="run_id=$RUN_ID"
    load_aws_env
    if [ -n "$INSTANCE_ID" ] && [ "$INSTANCE_ID" = "$PREV_ID" ]; then
      ssm_run 'set -eu; rm -f /run/deepcfr-stop-requested; if [ -f /etc/systemd/system/deepcfr-train.service ] && ! systemctl is-active --quiet deepcfr-train.service; then systemctl start deepcfr-train.service; fi'
    fi
    ;;
  stop)
    load_aws_env
    if [ -n "$INSTANCE_ID" ]; then
      STATE="$(aws_cmd ec2 describe-instances --instance-ids "$INSTANCE_ID" --query 'Reservations[0].Instances[0].State.Name' --output text)"
      if [ "$STATE" = "running" ]; then
        echo "Flushing resumable training state to s3://$BUCKET via SSM..."
        ssm_run 'set -eu; touch /run/deepcfr-stop-requested; if [ -f /etc/systemd/system/deepcfr-train.service ]; then systemctl stop deepcfr-train.service; fi; [ -f /etc/deepcfr-trainer.env ] || exit 0; . /etc/deepcfr-trainer.env; [ -z "${RUN_ID:-}" ] || [ ! -f "$WORK_DIR/train_started" ] || test -f "$WORK_DIR/last_sync_ok"'
      fi
    fi
    terraform -chdir="$TF_DIR" apply -auto-approve -var="instance_enabled=false"
    ;;
  status)
    load_aws_env
    if [ -n "$INSTANCE_ID" ]; then
      aws_cmd ec2 describe-instances --instance-ids "$INSTANCE_ID" --query 'Reservations[0].Instances[0].{Id:InstanceId,Type:InstanceType,Lifecycle:InstanceLifecycle,State:State.Name,AZ:Placement.AvailabilityZone}' --output table
    else
      echo "No active GPU instance (instance_enabled=false)."
    fi
    aws_cmd s3 ls "s3://$BUCKET/runs/" --recursive --human-readable || true ;;
  logs) RUN_ID="${1:-}"; require_run_id "$RUN_ID"; load_aws_env; aws_cmd s3 cp "s3://$BUCKET/runs/$RUN_ID/train.log" - | tail -n 100 ;;
  download)
    RUN_ID="${1:-}"; require_run_id "$RUN_ID"; shift
    load_aws_env
    EXCLUDES=(--exclude "train_state.pt")
    [ "${1:-}" = "--include-state" ] && EXCLUDES=()
    mkdir -p "$REPO_ROOT/bot-trainer/runs/$RUN_ID"
    aws_cmd s3 sync "s3://$BUCKET/runs/$RUN_ID/" "$REPO_ROOT/bot-trainer/runs/$RUN_ID/" "${EXCLUDES[@]}"
    ;;
  destroy) terraform -chdir="$TF_DIR" destroy ;;
  *)
    echo "Usage: $0 {init|sync-code|start <run_id> -- <args>|resume <run_id>|stop|status|logs <run_id>|download <run_id> [--include-state]|destroy}" >&2
    exit 1
    ;;
esac

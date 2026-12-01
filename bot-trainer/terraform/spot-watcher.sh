#!/usr/bin/env bash
set -euo pipefail

IMDS="${IMDS_URL:-http://169.254.169.254/latest}"
POLL_SEC="${POLL_INTERVAL_SEC:-5}"
STOP_CMD="${STOP_CMD:-systemctl stop deepcfr-train.service}"

get_token() { curl -fsS -X PUT "$IMDS/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600"; }

TOKEN="$(get_token)"
while true; do
  CODE="$(curl -sS -o /dev/null -w "%{http_code}" -H "X-aws-ec2-metadata-token: $TOKEN" "$IMDS/meta-data/spot/instance-action")"
  case "$CODE" in
    404) sleep "$POLL_SEC" ;;
    401) TOKEN="$(get_token)" ;;
    200) echo "Spot interruption notice received; draining training job" >&2; bash -c "$STOP_CMD"; exit 0 ;;
    *) echo "Unexpected IMDS spot/instance-action HTTP status: $CODE" >&2; exit 1 ;;
  esac
done

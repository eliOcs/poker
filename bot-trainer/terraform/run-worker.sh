#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${TRAINER_ENV_FILE:-/etc/deepcfr-trainer.env}"
# shellcheck source=/dev/null
source "$ENV_FILE"

if [ -z "${RUN_ID:-}" ]; then echo "RUN_ID is empty; nothing to run" >&2; exit 0; fi
if ! [[ "$RUN_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then echo "Invalid RUN_ID: $RUN_ID" >&2; exit 1; fi

REPO_DIR="$WORK_DIR/repo"
RUN_DIR="$WORK_DIR/runs/$RUN_ID"
S3_RUN="s3://$BUCKET/runs/$RUN_ID"
SYNC_INTERVAL="${SYNC_INTERVAL_SEC:-60}"
POWEROFF_BIN="${POWEROFF_CMD:-/sbin/poweroff}"
SYNC_OK_MARKER="$WORK_DIR/last_sync_ok"
STARTED_MARKER="$WORK_DIR/train_started"
STOP_SENTINEL="${STOP_SENTINEL:-/run/deepcfr-stop-requested}"
[ ! -f "$STOP_SENTINEL" ] || exit 0
mkdir -p "$REPO_DIR" "$RUN_DIR"

aws s3 cp "s3://$BUCKET/code/bot-trainer.tar.gz" "$WORK_DIR/bot-trainer.tar.gz"
tar -xzf "$WORK_DIR/bot-trainer.tar.gz" -C "$REPO_DIR"
cd "$REPO_DIR/bot-trainer"
export UV_CACHE_DIR="$WORK_DIR/.uv-cache"
uv sync --frozen --no-dev
[ -f "$STARTED_MARKER" ] || aws s3 sync "$S3_RUN/" "$RUN_DIR/"
aws s3 cp "$S3_RUN/train_args.txt" "$RUN_DIR/train_args.txt"

ARGS_FILE="$RUN_DIR/train_args.txt"
[ -s "$ARGS_FILE" ] || { echo "Missing $ARGS_FILE in $S3_RUN" >&2; exit 1; }
mapfile -t TRAIN_ARGS < "$ARGS_FILE"

SYNCER_PID=""
TRAIN_PID=""
STOPPED=0
cleanup_syncer() { if [ -n "$SYNCER_PID" ]; then kill "$SYNCER_PID" 2>/dev/null || true; wait "$SYNCER_PID" 2>/dev/null || true; SYNCER_PID=""; fi; }
on_stop() {
  STOPPED=1
  if [ -n "$TRAIN_PID" ] && kill -0 "$TRAIN_PID" 2>/dev/null; then
    kill -TERM "$TRAIN_PID" || true
  fi
}
trap cleanup_syncer EXIT
trap on_stop TERM INT

[ "$STOPPED" -eq 0 ] && [ ! -f "$STOP_SENTINEL" ] || exit 143
rm -f "$SYNC_OK_MARKER"
touch "$STARTED_MARKER"
(
  SLEEP_PID=""
  trap '[ -n "$SLEEP_PID" ] && kill "$SLEEP_PID" 2>/dev/null || true; exit 0' TERM INT
  while true; do
    sleep "$SYNC_INTERVAL" &
    SLEEP_PID=$!
    wait "$SLEEP_PID" || break
    if ! aws s3 sync "$RUN_DIR/" "$S3_RUN/" --exclude "*.tmp.*" --only-show-errors; then
      echo "[warn] periodic S3 sync to $S3_RUN failed" >&2
    fi
  done
) >> "$RUN_DIR/train.log" 2>&1 &
SYNCER_PID=$!

set +e
if [ "$STOPPED" -eq 0 ] && [ ! -f "$STOP_SENTINEL" ]; then
  .venv/bin/deepcfr train "${TRAIN_ARGS[@]}" --out-dir "$RUN_DIR" --auto-resume --save-state-every "$SAVE_STATE_EVERY" >> "$RUN_DIR/train.log" 2>&1 &
  TRAIN_PID=$!
  [ "$STOPPED" -eq 0 ] && [ ! -f "$STOP_SENTINEL" ] || kill -TERM "$TRAIN_PID" 2>/dev/null || true
  while true; do
    wait "$TRAIN_PID"
    RC=$?
    kill -0 "$TRAIN_PID" 2>/dev/null || break
  done
else
  RC=143
fi
set -e

cleanup_syncer

EXPORT_RC=0
if [ "$RC" -eq 0 ] && [ -f "$RUN_DIR/latest.pt" ]; then
  set +e
  .venv/bin/deepcfr export --checkpoint "$RUN_DIR/latest.pt" --out "$RUN_DIR/$RUN_ID.dcp" >> "$RUN_DIR/train.log" 2>&1
  EXPORT_RC=$?
  set -e
fi
aws s3 sync "$RUN_DIR/" "$S3_RUN/" --exclude "*.tmp.*"
touch "$SYNC_OK_MARKER"
[ "$RC" -eq 0 ] && RC="$EXPORT_RC"

if [ "$STOPPED" -eq 0 ] && [ "${AUTO_TERMINATE:-false}" = "true" ]; then
  "$POWEROFF_BIN"
fi
exit "$RC"

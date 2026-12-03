"""Behavioral tests for AWS GPU trainer bootstrap, S3 worker drain, and Spot watcher."""

from __future__ import annotations

import base64
import http.server
import signal
import stat
import subprocess
import tarfile
import threading
import time
from pathlib import Path

TF_DIR = Path(__file__).resolve().parents[1] / "terraform"


def _write_exe(path: Path, body: str) -> None:
    path.write_text(f"#!/usr/bin/env bash\n{body}\n")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def _setup_fake_worker_env(
    tmp_path: Path, deepcfr_body: str, *, fail_final_sync: bool = False
) -> tuple[Path, Path, Path, dict[str, str]]:
    s3_root, work_dir, fake_bin = tmp_path / "s3", tmp_path / "work", tmp_path / "bin"
    for d in (s3_root / "code", s3_root / "runs" / "v8_run", fake_bin):
        d.mkdir(parents=True)
    (s3_root / "runs" / "v8_run" / "train_args.txt").write_text("--iters\n4\n")

    pkg_dir = tmp_path / "pkg"
    venv_bin = pkg_dir / "bot-trainer" / ".venv" / "bin"
    venv_bin.mkdir(parents=True)
    _write_exe(venv_bin / "deepcfr", deepcfr_body)
    with tarfile.open(s3_root / "code" / "bot-trainer.tar.gz", "w:gz") as tar:
        tar.add(pkg_dir / "bot-trainer", arcname="bot-trainer")

    _write_exe(
        fake_bin / "uv",
        f'[ "${{UV_CACHE_DIR:-}}" = "{work_dir}/.uv-cache" ] || {{ echo "unexpected UV_CACHE_DIR=${{UV_CACHE_DIR:-}}" >&2; exit 1; }}',
    )
    fail_flag = "1" if fail_final_sync else "0"
    _write_exe(
        fake_bin / "aws",
        f'set -euo pipefail\nS3="{s3_root}"; FAIL="{fail_flag}"\n'
        'sub="$2"; src="$3"; dst="$4"\n'
        'to_local() { local p="$1"; if [[ "$p" == s3://* ]]; then p="${p#s3://}"; echo "$S3/${p#*/}"; else echo "$p"; fi; }\n'
        'if [ "$sub" = "cp" ]; then cp "$(to_local "$src")" "$(to_local "$dst")"; exit 0; fi\n'
        'if [ "$sub" = "sync" ]; then\n'
        '  if [[ "$dst" == s3://* ]] && [ "$FAIL" = "1" ]; then echo "s3 error" >&2; exit 1; fi\n'
        '  s="$(to_local "$src")"; d="$(to_local "$dst")"; mkdir -p "$d"\n'
        '  cp -a "$s"/. "$d"/ 2>/dev/null || true\n'
        "  exit 0\n"
        "fi\nexit 1",
    )
    poweroff_flag = tmp_path / "poweroff.called"
    _write_exe(fake_bin / "fake-poweroff", f'touch "{poweroff_flag}"')
    env_file = tmp_path / "trainer.env"
    env_file.write_text(
        f"BUCKET=bkt\nRUN_ID=v8_run\nSAVE_STATE_EVERY=10\nAUTO_TERMINATE=true\nWORK_DIR={work_dir}\n"
    )
    env = {
        "PATH": f"{fake_bin}:/usr/bin:/bin",
        "HOME": str(tmp_path),
        "TRAINER_ENV_FILE": str(env_file),
        "SYNC_INTERVAL_SEC": "3600",
        "POWEROFF_CMD": str(fake_bin / "fake-poweroff"),
        "STOP_SENTINEL": str(tmp_path / "stop_requested"),
    }
    return s3_root / "runs" / "v8_run", poweroff_flag, work_dir, env


def _render_userdata(tmp_path: Path) -> Path:
    rendered = (
        (TF_DIR / "user-data.sh.tftpl")
        .read_text()
        .replace("${bucket_name}", "test-bucket")
        .replace("${run_id}", "v8")
        .replace("${save_state_every}", "25")
        .replace("${auto_terminate}", "true")
        .replace("${max_runtime_sec}", "50220")
        .replace("${run_worker_b64}", base64.b64encode(b"#!/bin/bash\n").decode())
        .replace("${spot_watcher_b64}", base64.b64encode(b"#!/bin/bash\n").decode())
        .replace("$${", "${")
    )
    script = tmp_path / "user-data.sh"
    script.write_text(rendered)
    return script


def test_userdata_arms_budget_guard_before_bootstrap_dependencies(tmp_path: Path) -> None:
    script = _render_userdata(tmp_path)
    fake_bin, state_dir = tmp_path / "bin", tmp_path / "systemd-state"
    fake_bin.mkdir()
    state_dir.mkdir()
    _write_exe(
        fake_bin / "systemctl",
        f'cmd="$1"; shift; now=0; units=()\nfor a in "$@"; do [ "$a" = "--now" ] && now=1 || units+=("$a"); done\n'
        f'for u in "${{units[@]}}"; do case "$cmd" in enable) touch "{state_dir}/$u.enabled"; if [ "$now" -eq 1 ]; then touch "{state_dir}/$u.started"; fi ;; start) touch "{state_dir}/$u.started" ;; esac; done\nexit 0',
    )
    _write_exe(fake_bin / "mountpoint", "exit 1")
    _write_exe(
        fake_bin / "lsblk",
        'paths=0; for a in "$@"; do case "$a" in --paths) paths=1 ;; --*) ;; -*p*) paths=1 ;; esac; done\n'
        '[ "$paths" -eq 1 ] && name=/dev/nvme1n1 || name=nvme1n1\n'
        'echo "NAME=\\"$name\\" TYPE=\\"disk\\" MOUNTPOINT=\\"\\" FSTYPE=\\"\\" MODEL=\\"Amazon EC2 NVMe Instance Storage\\""',
    )
    mkfs_log = tmp_path / "mkfs.log"
    _write_exe(
        fake_bin / "mkfs.ext4",
        f'echo "$*" > "{mkfs_log}"; echo "simulated disk failure" >&2; exit 1',
    )

    root_prefix = tmp_path / "root"
    env = {
        "PATH": f"{fake_bin}:/usr/bin:/bin",
        "ROOT_PREFIX": str(root_prefix),
        "HOME": str(tmp_path),
    }
    res = subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True, timeout=15)
    assert res.returncode != 0
    assert (state_dir / "deepcfr-budget-guard.timer.enabled").exists() and (
        state_dir / "deepcfr-budget-guard.timer.started"
    ).exists()
    assert (
        "OnBootSec=50220s"
        in (root_prefix / "etc/systemd/system/deepcfr-budget-guard.timer").read_text()
    )
    assert "/dev/nvme1n1" in mkfs_log.read_text()


def test_userdata_reuses_dlami_premounted_nvme_and_skips_formatted_disks(tmp_path: Path) -> None:
    script = _render_userdata(tmp_path)
    fake_bin, swap_init, swap_active = (
        tmp_path / "bin",
        tmp_path / "swap.init",
        tmp_path / "swap.active",
    )
    fake_bin.mkdir()
    for cmd in ("systemctl", "apt-get", "dpkg", "curl", "tar", "g++", "aws", "uv"):
        _write_exe(fake_bin / cmd, "exit 0")
    _write_exe(fake_bin / "fallocate", 'touch "$3"')
    _write_exe(
        fake_bin / "mkswap",
        f'[ -f "$1" ] || exit 1\n! grep -Fxq "$1" "{swap_active}" 2>/dev/null || {{ echo "swap active" >&2; exit 1; }}\necho "$1" >> "{swap_init}"',
    )
    _write_exe(
        fake_bin / "swapon",
        f'if [[ "${{1:-}}" == --show* ]]; then cat "{swap_active}" 2>/dev/null || true; exit 0; fi\n'
        f'[ -f "$1" ] && [ "$(stat -c %a "$1")" = "600" ] && grep -Fxq "$1" "{swap_init}" 2>/dev/null || exit 1\n'
        f'echo "$1" >> "{swap_active}"',
    )
    _write_exe(fake_bin / "mountpoint", "exit 0")
    _write_exe(fake_bin / "mkfs.ext4", 'echo "unexpected mkfs" >&2; exit 1')

    dlami_root = tmp_path / "dlami-root"
    nvme_swap = dlami_root / "opt/dlami/nvme/deepcfr/swapfile"
    (dlami_root / "opt/dlami/nvme").mkdir(parents=True)
    env = {
        "PATH": f"{fake_bin}:/usr/bin:/bin",
        "ROOT_PREFIX": str(dlami_root),
        "HOME": str(tmp_path),
    }
    res = subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True, timeout=15)
    assert res.returncode == 0, res.stderr
    assert (
        f"WORK_DIR={dlami_root}/opt/dlami/nvme/deepcfr"
        in (dlami_root / "etc/deepcfr-trainer.env").read_text()
    )
    assert (
        "OOMPolicy=continue"
        in (dlami_root / "etc/systemd/system/deepcfr-train.service").read_text()
    )
    assert str(nvme_swap) in swap_active.read_text().splitlines()
    assert (
        subprocess.run(
            ["bash", str(script)], env=env, capture_output=True, text=True, timeout=15
        ).returncode
        == 0
    )

    swap_init.unlink()
    swap_active.unlink()
    res_retry = subprocess.run(
        ["bash", str(script)], env=env, capture_output=True, text=True, timeout=15
    )
    assert res_retry.returncode == 0, res_retry.stderr
    assert str(nvme_swap) in swap_active.read_text().splitlines()

    swap_init.unlink()
    swap_active.unlink()
    _write_exe(fake_bin / "mountpoint", "exit 1")
    _write_exe(
        fake_bin / "lsblk",
        'echo "NAME=\\"/dev/nvme1n1\\" TYPE=\\"disk\\" MOUNTPOINT=\\"\\" FSTYPE=\\"LVM2_member\\" MODEL=\\"Amazon EC2 NVMe Instance Storage\\""',
    )
    lvm_root = tmp_path / "lvm-root"
    env_lvm = {
        "PATH": f"{fake_bin}:/usr/bin:/bin",
        "ROOT_PREFIX": str(lvm_root),
        "HOME": str(tmp_path),
    }
    res_lvm = subprocess.run(
        ["bash", str(script)], env=env_lvm, capture_output=True, text=True, timeout=15
    )
    assert res_lvm.returncode == 0, res_lvm.stderr
    assert (
        f"WORK_DIR={lvm_root}/var/lib/deepcfr" in (lvm_root / "etc/deepcfr-trainer.env").read_text()
    )
    assert not swap_active.exists()


def test_run_worker_drains_on_sigterm_and_uploads_saved_checkpoint_without_poweroff(
    tmp_path: Path,
) -> None:
    ready_file = tmp_path / "deepcfr.ready"
    deepcfr_body = (
        f'out=""; while [ $# -gt 0 ]; do [ "$1" = "--out-dir" ] && out="$2"; shift; done\n'
        'on_term() { sleep 0.2; echo "saved-state" > "$out/train_state.pt"; exit 143; }\n'
        f'trap on_term TERM\ntouch "{ready_file}"\nwhile true; do sleep 0.05; done'
    )
    s3_run, poweroff_flag, work_dir, env = _setup_fake_worker_env(tmp_path, deepcfr_body)
    proc = subprocess.Popen(
        ["bash", str(TF_DIR / "run-worker.sh")],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        deadline = time.monotonic() + 15.0
        while not ready_file.exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        assert ready_file.exists(), "worker did not start deepcfr before timeout"
        proc.send_signal(signal.SIGTERM)
        _, stderr = proc.communicate(timeout=15)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)
    assert proc.returncode == 143, stderr
    assert (s3_run / "train_state.pt").read_text().strip() == "saved-state"
    assert (work_dir / "last_sync_ok").exists()
    assert not poweroff_flag.exists()


def test_run_worker_exports_dcp_and_guards_poweroff_on_final_sync(tmp_path: Path) -> None:
    deepcfr_body = (
        'cmd="$1"; shift; args="$*"; out=""\n'
        'while [ $# -gt 0 ]; do case "$1" in --out-dir|--out) out="$2" ;; esac; shift; done\n'
        'if [ "$cmd" = "train" ]; then echo "$args|$(cat "$out/train_state.pt" 2>/dev/null || true)" > "$out/seen.txt"; echo "ckpt" > "$out/latest.pt"; else echo "dcp" > "$out"; fi'
    )
    s3_run, poweroff_flag, work_dir, env = _setup_fake_worker_env(tmp_path / "ok", deepcfr_body)
    res = subprocess.run(
        ["bash", str(TF_DIR / "run-worker.sh")], env=env, capture_output=True, text=True, timeout=15
    )
    assert res.returncode == 0, res.stderr
    assert (
        (s3_run / "v8_run.dcp").read_text().strip() == "dcp"
        and (work_dir / "last_sync_ok").exists()
        and poweroff_flag.exists()
    )

    fail_export_body = 'cmd="$1"; shift; out=""; while [ $# -gt 0 ]; do case "$1" in --out-dir|--out) out="$2" ;; esac; shift; done; [ "$cmd" = "train" ] && echo "ckpt" > "$out/latest.pt" || { echo "export boom" >&2; exit 2; }'
    fe_s3, _, _, fe_env = _setup_fake_worker_env(tmp_path / "fail_export", fail_export_body)
    assert (
        subprocess.run(
            ["bash", str(TF_DIR / "run-worker.sh")],
            env=fe_env,
            capture_output=True,
            text=True,
            timeout=15,
        ).returncode
        == 2
        and (fe_s3 / "latest.pt").read_text().strip() == "ckpt"
    )

    fail_s3, fail_poweroff, fail_work, fail_env = _setup_fake_worker_env(
        tmp_path / "fail_sync", deepcfr_body, fail_final_sync=True
    )
    (fail_s3 / "train_state.pt").write_text("stale-s3")
    assert (
        subprocess.run(
            ["bash", str(TF_DIR / "run-worker.sh")],
            env=fail_env,
            capture_output=True,
            text=True,
            timeout=15,
        ).returncode
        != 0
        and not fail_poweroff.exists()
        and not (fail_work / "last_sync_ok").exists()
    )

    (fail_work / "runs" / "v8_run" / "train_state.pt").write_text("newer-local")
    (fail_s3 / "train_args.txt").write_text("--iters\n8\n")
    aws_bin = Path(fail_env["PATH"].split(":")[0]) / "aws"
    aws_bin.write_text(aws_bin.read_text().replace('FAIL="1"', 'FAIL="0"'))
    assert (
        subprocess.run(
            ["bash", str(TF_DIR / "run-worker.sh")],
            env=fail_env,
            capture_output=True,
            text=True,
            timeout=15,
        ).returncode
        == 0
    )
    seen = (fail_s3 / "seen.txt").read_text()
    assert (
        "--iters 8" in seen
        and "--auto-resume" in seen
        and "newer-local" in seen
        and (fail_s3 / "train_state.pt").read_text().strip() == "newer-local"
    )


def test_spot_watcher_handles_404_401_200_and_fails_loudly_on_500(tmp_path: Path) -> None:
    def run_watcher(
        plan: list[tuple[str, int]],
    ) -> tuple[subprocess.CompletedProcess[str], Path, list[int]]:
        idx, tokens = [0], [0]

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_PUT(self) -> None:
                tokens[0] += 1
                self.send_response(200)
                self.end_headers()
                self.wfile.write(f"tok-{tokens[0]}".encode())

            def do_GET(self) -> None:
                expected_tok, code = plan[min(idx[0], len(plan) - 1)]
                idx[0] += 1
                got_tok = self.headers.get("X-aws-ec2-metadata-token")
                self.send_response(code if got_tok == expected_tok else 401)
                self.end_headers()

            def log_message(self, *_args: object) -> None:
                return

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        stop_flag = tmp_path / f"stop_{plan[0][1]}.flag"
        try:
            env = {
                "PATH": "/usr/bin:/bin",
                "IMDS_URL": f"http://127.0.0.1:{srv.server_port}/latest",
                "POLL_INTERVAL_SEC": "0.05",
                "STOP_CMD": f'touch "{stop_flag}"',
            }
            res = subprocess.run(
                ["bash", str(TF_DIR / "spot-watcher.sh")],
                env=env,
                capture_output=True,
                text=True,
                timeout=15,
            )
        finally:
            srv.shutdown()
            srv.server_close()
            t.join(timeout=5)
        return res, stop_flag, tokens

    ok_res, stop_flag, tokens = run_watcher([("tok-1", 404), ("tok-1", 401), ("tok-2", 200)])
    assert ok_res.returncode == 0 and stop_flag.exists() and tokens[0] == 2

    err_res, err_stop, _ = run_watcher([("tok-1", 500)])
    assert err_res.returncode != 0 and not err_stop.exists() and "500" in err_res.stderr


def test_train_aws_launcher_parses_outputs_rejects_abbreviations_and_checks_sync_marker(
    tmp_path: Path,
) -> None:
    fake_bin, ssm_params, tf_apply_log = (
        tmp_path / "bin",
        tmp_path / "ssm_params.json",
        tmp_path / "tf_apply.log",
    )
    work_dir, env_file, stop_sentinel, svc_file, start_state = (
        tmp_path / "work",
        tmp_path / "deepcfr.env",
        tmp_path / "stop_requested",
        tmp_path / "deepcfr-train.service",
        tmp_path / "start_attempts",
    )
    work_dir.mkdir()
    fake_bin.mkdir()
    svc_file.write_text("[Unit]\n")
    env_file.write_text(
        f"BUCKET=bkt\nRUN_ID=v8\nSAVE_STATE_EVERY=10\nAUTO_TERMINATE=false\nWORK_DIR={work_dir}\n"
    )
    _write_exe(
        fake_bin / "terraform",
        f'if [ "$2" = "output" ]; then echo \'{{"bucket_name":{{"value":"bkt"}},"aws_profile":{{"value":"p"}},"aws_region":{{"value":"eu-central-1"}},"instance_id":{{"value":"i-123"}}}}\'; exit 0; fi\nprintf "%s\\n" "$*" >> "{tf_apply_log}"; exit 0',
    )
    _write_exe(
        fake_bin / "aws",
        f'if [ "$5" = "ec2" ]; then echo running; exit 0; fi\n'
        f'if [ "$5" = "ssm" ] && [ "$6" = "send-command" ]; then while [ $# -gt 0 ]; do [ "$1" = "--parameters" ] && printf "%s" "$2" > "{ssm_params}"; shift; done; echo cmd-1; exit 0; fi\n'
        f'if [ "$5" = "ssm" ] && [ "$6" = "wait" ]; then cmd="$(python3 -c \'import json, sys; print(json.load(open(sys.argv[1]))["commands"][0])\' "{ssm_params}")"; cmd="${{cmd//\\/etc\\/deepcfr-trainer.env/{env_file}}}"; cmd="${{cmd//\\/run\\/deepcfr-stop-requested/{stop_sentinel}}}"; cmd="${{cmd//\\/etc\\/systemd\\/system\\/deepcfr-train.service/{svc_file}}}"; /bin/sh -c "$cmd"; exit $?; fi; exit 0',
    )
    _write_exe(
        fake_bin / "systemctl",
        f'if [ "$1" = "is-active" ]; then [ -f "{start_state}.running" ] && exit 0 || exit 3; fi\n'
        f'if [ "$1" = "start" ]; then if [ ! -f "{start_state}.1" ]; then touch "{start_state}.1"; exit 1; fi; touch "{start_state}.running"; exit 0; fi\nexit 0',
    )
    env = {
        "PATH": f"{fake_bin}:/usr/bin:/bin",
        "HOME": str(tmp_path),
        "TRAINER_ENV_FILE": str(env_file),
        "STOP_SENTINEL": str(stop_sentinel),
    }
    bad = subprocess.run(
        ["bash", str(TF_DIR / "train-aws.sh"), "start", "v8", "--", "--resume-f", "x.pt"],
        env=env,
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert bad.returncode != 0 and "omit --resume-f" in bad.stderr

    assert (
        subprocess.run(
            ["bash", str(TF_DIR / "train-aws.sh"), "stop"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        ).returncode
        == 0
        and "instance_enabled=false" in tf_apply_log.read_text()
    )
    assert (
        subprocess.run(
            ["bash", str(TF_DIR / "run-worker.sh")],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        ).returncode
        == 0
        and not (work_dir / "train_started").exists()
    )
    tf_apply_log.unlink()

    (work_dir / "train_started").write_text("")
    assert (
        subprocess.run(
            ["bash", str(TF_DIR / "train-aws.sh"), "stop"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        ).returncode
        != 0
        and not tf_apply_log.exists()
    )
    (work_dir / "last_sync_ok").write_text("")
    assert (
        subprocess.run(
            ["bash", str(TF_DIR / "train-aws.sh"), "stop"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        ).returncode
        == 0
        and "instance_enabled=false" in tf_apply_log.read_text()
    )

    assert (
        subprocess.run(
            ["bash", str(TF_DIR / "train-aws.sh"), "resume", "v8"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        ).returncode
        != 0
        and not stop_sentinel.exists()
    )
    assert (
        subprocess.run(
            ["bash", str(TF_DIR / "train-aws.sh"), "resume", "v8"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        ).returncode
        == 0
        and (tmp_path / "start_attempts.running").exists()
    )

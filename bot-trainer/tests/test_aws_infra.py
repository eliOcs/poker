"""Behavioral tests for AWS GPU trainer bootstrap scripts."""

from __future__ import annotations

import stat
import subprocess
from pathlib import Path

TF_DIR = Path(__file__).resolve().parents[1] / "terraform"


def _write_exe(path: Path, body: str) -> None:
    path.write_text(f"#!/usr/bin/env bash\n{body}\n")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def test_userdata_arms_budget_guard_before_bootstrap_dependencies(tmp_path: Path) -> None:
    rendered = (TF_DIR / "user-data.sh.tftpl").read_text().replace("${bucket_name}", "test-bucket").replace("${max_runtime_sec}", "50400").replace("$${", "${")
    script = tmp_path / "user-data.sh"
    script.write_text(rendered)

    fake_bin, state_dir = tmp_path / "bin", tmp_path / "systemd-state"
    fake_bin.mkdir()
    state_dir.mkdir()
    _write_exe(
        fake_bin / "systemctl",
        f'cmd="$1"; shift; now=0; units=()\nfor a in "$@"; do [ "$a" = "--now" ] && now=1 || units+=("$a"); done\n'
        f'for u in "${{units[@]}}"; do case "$cmd" in enable) touch "{state_dir}/$u.enabled"; if [ "$now" -eq 1 ]; then touch "{state_dir}/$u.started"; fi ;; start) touch "{state_dir}/$u.started" ;; esac; done\nexit 0',
    )
    _write_exe(
        fake_bin / "lsblk",
        'paths=0; for a in "$@"; do case "$a" in --paths) paths=1 ;; --*) ;; -*p*) paths=1 ;; esac; done\n'
        '[ "$paths" -eq 1 ] && name=/dev/nvme1n1 || name=nvme1n1\n'
        'echo "NAME=\\"$name\\" TYPE=\\"disk\\" MOUNTPOINT=\\"\\" MODEL=\\"Amazon EC2 NVMe Instance Storage\\""',
    )
    mkfs_log = tmp_path / "mkfs.log"
    _write_exe(fake_bin / "mkfs.ext4", f'echo "$*" > "{mkfs_log}"; echo "simulated disk failure" >&2; exit 1')

    root_prefix = tmp_path / "root"
    env = {"PATH": f"{fake_bin}:/usr/bin:/bin", "ROOT_PREFIX": str(root_prefix), "HOME": str(tmp_path)}
    res = subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True, timeout=15)

    assert res.returncode != 0
    assert (state_dir / "deepcfr-budget-guard.timer.enabled").exists() and (state_dir / "deepcfr-budget-guard.timer.started").exists()
    assert "OnBootSec=50400s" in (root_prefix / "etc/systemd/system/deepcfr-budget-guard.timer").read_text()
    assert "/dev/nvme1n1" in mkfs_log.read_text()

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const hook = fileURLToPath(
  new URL("../../../.kamal/hooks/pre-app-boot", import.meta.url),
);

/**
 * @param {import('node:test').TestContext} t
 * @param {{ hosts: string, running?: string, psFails?: boolean, stopFails?: boolean }} servers
 */
function runPreAppBootHook(
  t,
  { hosts, running = "", psFails = false, stopFails = false },
) {
  const bin = mkdtempSync(join(tmpdir(), "poker-pre-app-boot-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const log = join(bin, "calls.log");
  writeFileSync(log, "");
  const stub = (/** @type {string} */ name, /** @type {string} */ body) => {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`);
    chmodSync(path, 0o755);
  };
  stub("ssh", 'for remote; do :; done\nexec sh -c "$remote"');
  stub(
    "docker",
    `case "$*" in
  "ps "*)
    case "$*" in *"--filter label=service=poker"*) ;; *) exit 0 ;; esac
    case "$*" in *"--filter label=role=web"*) ;; *) exit 0 ;; esac
    case "$*" in *"--quiet"*) ;; *) echo "CONTAINER ID   IMAGE"; exit 0 ;; esac
    ${psFails ? "exit 1" : `printf '%s' '${running}'`} ;;
  "stop "*) ${stopFails ? "exit 1" : "exit 0"} ;;
esac`,
  );
  const result = spawnSync("sh", [hook], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      KAMAL_HOSTS: hosts,
      KAMAL_SERVICE: "poker",
    },
    encoding: "utf8",
  });
  const calls = readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => /^(ssh|docker stop)/.test(line))
    .map((line) => line.replace(/^ssh .*(ubuntu@\S+).*$/s, "ssh $1"));
  return { status: result.status, calls };
}

test("stops the app running on each host before the new one boots", (t) => {
  const { status, calls } = runPreAppBootHook(t, {
    hosts: "a,b",
    running: "c1",
  });

  assert.equal(status, 0);
  assert.deepEqual(calls, [
    "ssh ubuntu@a",
    "docker stop c1",
    "ssh ubuntu@b",
    "docker stop c1",
  ]);
});

test("stops nothing on a host where the app is not running", (t) => {
  const { status, calls } = runPreAppBootHook(t, { hosts: "a" });

  assert.equal(status, 0);
  assert.deepEqual(calls, ["ssh ubuntu@a"]);
});

test("stops the boot when it cannot tell whether the app is running", (t) => {
  const { status, calls } = runPreAppBootHook(t, {
    hosts: "a",
    psFails: true,
  });

  assert.notEqual(status, 0);
  assert.deepEqual(calls, ["ssh ubuntu@a"]);
});

test("stops the boot when the running app does not stop", (t) => {
  const { status } = runPreAppBootHook(t, {
    hosts: "a,b",
    running: "c1",
    stopFails: true,
  });

  assert.notEqual(status, 0);
});

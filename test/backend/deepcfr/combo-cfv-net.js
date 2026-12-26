import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { loadTurnCfvNet } from "../../../src/backend/deepcfr/turn-cfv-net.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-combo-cfv-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A v2 `.bin` whose weights the bot-trainer parity test rebuilds. @param {"TCFV" | "FCFV"} kind @param {[number, number, number]} [dims] */
export function comboNetBytes(kind, [h, emb, enc] = [8, 4, 6]) {
  const base = h * (12 + 1 + 256 + 2 * (h + 1)) + 128;
  const combo = 2 * (emb + 5) * (h + 1) + enc * (22 + 1 + emb) + emb;
  const buf = Buffer.alloc(20 + (base + combo) * 4);
  buf.write(`${kind}02`, "ascii");
  [h, emb, enc].forEach((d, i) => buf.writeUInt32LE(d, 8 + i * 4));
  for (let i = 0; i < base + combo; i += 1) {
    buf.writeFloatLE((((i * 7919) % 2003) / 2003 - 0.5) / 2, 20 + i * 4);
  }
  return buf;
}

/** @param {"TCFV" | "FCFV"} kind @param {Buffer} [bytes] */
export function loadComboNet(kind, bytes = comboNetBytes(kind)) {
  const file = path.join(dir, `${kind}.bin`);
  fs.writeFileSync(file, bytes);
  return loadTurnCfvNet(file, Buffer.from(`${kind}01\0\0`));
}

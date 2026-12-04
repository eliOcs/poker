#!/usr/bin/env node
import { serveDecisions } from "./serve-decisions.js";

serveDecisions(process.argv.slice(2), {
  input: process.stdin,
  output: process.stdout,
  log: process.stderr,
});

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { SESClient } from "@aws-sdk/client-ses";
import {
  sendSignInEmail,
  sendTournamentStartEmail,
} from "../../src/backend/email.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";

const originalSinkDir = process.env.EMAIL_SINK_DIR;
const originalFromEmail = process.env.SES_FROM_EMAIL;

describe("sending email", () => {
  /** @type {string} */
  let dataDir;

  beforeEach(async () => {
    dataDir = await createTempDataDir();
  });

  afterEach(async () => {
    if (originalSinkDir === undefined) delete process.env.EMAIL_SINK_DIR;
    else process.env.EMAIL_SINK_DIR = originalSinkDir;
    if (originalFromEmail === undefined) delete process.env.SES_FROM_EMAIL;
    else process.env.SES_FROM_EMAIL = originalFromEmail;
    restoreDataDir();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("writes each email to the sink directory when one is configured", async () => {
    const sinkDir = join(dataDir, "emails");
    process.env.EMAIL_SINK_DIR = sinkDir;

    const result = await sendSignInEmail({
      toEmail: "alice+poker@example.com",
      appOrigin: "https://plutonpoker.com",
      signInUrl: "https://plutonpoker.com/auth/email-sign-in/callback?token=t",
      expiresInMinutes: 15,
    });

    const [fileName] = await readdir(sinkDir);
    assert.equal(result.sinkFileName, fileName);
    const email = JSON.parse(
      await readFile(join(sinkDir, /** @type {string} */ (fileName)), "utf8"),
    );
    assert.equal(email.subject, "Sign in to Pluton Poker");
    assert.match(email.text, /callback\?token=t/);
  });

  it("sends through SES from the site's address otherwise", async (t) => {
    delete process.env.EMAIL_SINK_DIR;
    delete process.env.SES_FROM_EMAIL;
    /** @type {import("@aws-sdk/client-ses").SendEmailCommandInput[]} */
    const sent = [];
    t.mock.method(SESClient.prototype, "send", async (command) => {
      sent.push(command.input);
    });

    const result = await sendTournamentStartEmail({
      toEmail: "bob@example.com",
      appOrigin: "https://plutonpoker.com",
      tournamentName: "Friday Night",
      signInUrl: "https://plutonpoker.com/auth/email-sign-in/callback?token=t",
      expiresInMinutes: 15,
    });

    assert.deepEqual(result, {
      kind: "tournament_start",
      provider: "ses",
      toEmail: "bob@example.com",
    });
    assert.equal(sent[0].Source, "no-reply@plutonpoker.com");
    assert.deepEqual(sent[0].Destination.ToAddresses, ["bob@example.com"]);
  });
});

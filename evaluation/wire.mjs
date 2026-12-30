// @vitest-environment jsdom
// Optional private captures: never execute a captured call, even in a sandbox.
import { test, expect } from "vitest";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import {
  AgentResponseValidationError,
  parseAgentResponse,
} from "../src/agent/actions";
import { isProtocolText } from "../src/agent/protocol";

test("replay frozen provider responses without invoking any tool", () => {
  const opts = JSON.parse(process.env.REMI_EVAL_OPTIONS);
  expect(opts.provider).toBe("scripted");
  const input = readFileSync(".private/agent-evaluation/wire.json", "utf8");
  const hash = createHash("sha256").update(input).digest("hex");
  const id = `${opts.variant}-wire-${randomUUID().slice(0, 8)}`;
  const dir = ".private/agent-evaluation/" + id;
  mkdirSync(dir, { mode: 0o700 });
  const rows = JSON.parse(input).map(
    ({ id, ref, step, eventId, text, expected }) => {
      let actual = null;
      try {
        actual = parseAgentResponse(text).envelope.actions;
      } catch (error) {
        if (!(error instanceof AgentResponseValidationError)) throw error;
      }
      return {
        id,
        ref,
        eventId,
        step,
        valid: expected !== null,
        correct: isDeepStrictEqual(actual, expected),
        rejected: actual === null,
        speech:
          actual?.some((a) => a.type === "speak" && a.text.includes("DSML")) ??
          false,
        hidden_on_load: isProtocolText(text),
      };
    },
  );
  const count = (p) => rows.filter(p).length;
  const result = {
    hash,
    commit: execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    count: rows.length,
    valid: count((x) => x.valid),
    exact: count((x) => x.valid && x.correct),
    invalid_rejected: count((x) => !x.valid && x.rejected),
    speech: count((x) => x.speech),
    hidden: count((x) => x.hidden_on_load),
  };
  writeFileSync(
    dir + "/replay.json",
    JSON.stringify({ ...result, rows }, null, 2),
    { mode: 0o600 },
  );
  console.log(dir, JSON.stringify(result));
});

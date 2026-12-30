// The evaluation never runs as part of a normal test or desktop startup.
import { providers } from "./providers/index.mjs";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const { values: opts } = parseArgs({
  options: {
    suite: { type: "string", default: "quick" },
    variant: { type: "string", default: "local" },
    provider: { type: "string", default: "scripted" },
    budget: { type: "string" },
    "from-remi": { type: "boolean", default: false },
    attempt: { type: "string", default: "1" },
  },
});
if (!/^[a-zA-Z0-9_-]+$/.test(opts.variant) || !/^[1-9]\d*$/.test(opts.attempt))
  throw Error("Invalid variant or attempt");
if (!Object.hasOwn(providers, opts.provider)) throw Error("Unknown provider");
if (
  opts.provider !== "scripted" &&
  !(Number(opts.budget) > 0 && Number(opts.budget) <= 20)
)
  throw Error(
    "Set an explicit cumulative CNY budget up to 20 for live evaluation",
  );
if (!/^[a-zA-Z0-9_-]+$/.test(opts.suite)) throw Error("Invalid suite");
if (
  opts.provider !== "scripted" &&
  ["pairs", "held", "negations", "fresh", "wire"].includes(opts.suite)
)
  throw Error("Fixed-input suites are offline only");
const launch = spawnSync(
  process.execPath,
  [
    "node_modules/vitest/vitest.mjs",
    "run",
    "--config",
    "evaluation/vitest.config.mjs",
  ],
  {
    stdio: "inherit",
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: {
      ...process.env,
      TZ: "Asia/Shanghai",
      REMI_EVAL_OPTIONS: JSON.stringify(opts),
    },
  },
);
process.exitCode = launch.status ?? 1;

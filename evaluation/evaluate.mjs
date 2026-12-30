// Real AgentRuntime, context builder, registry and Rust storage. The only
// provider inputs are the messages produced by Remi for this turn.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  readFileSync,
  mkdirSync,
  writeFileSync,
  appendFileSync,
} from "node:fs";
import { performance } from "node:perf_hooks";
import { JSDOM } from "jsdom";
import { expect, test, vi } from "vitest";
import { createDesktopRuntime } from "../src/agent/desktop";
import { scriptedProvider } from "../src/agent/tests/fixtures";
import { getBuiltinSkillCatalog } from "../src/skills/builtins";
import { at, cases, suites, script } from "./cases.mjs";
import { openStore } from "./store.mjs";
import { measure } from "./measure.mjs";
import { providers } from "./providers/index.mjs";

const bridge = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge }));
const opts = JSON.parse(process.env.REMI_EVAL_OPTIONS);
const real = opts.provider !== "scripted";
const runId = `${opts.variant}-${opts.provider}-${opts.suite}-${randomUUID().slice(0, 8)}`;
const root = `.private/agent-evaluation/${runId}`;
const soul = readFileSync("src/soul/SOUL.md", "utf8");
const write = (file, data) =>
  writeFileSync(`${root}/${file}`, JSON.stringify(data, null, 2) + "\n", {
    mode: 0o600,
  });
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const sha = (data) => createHash("sha256").update(data).digest("hex");
const planned = suites[opts.suite] ?? cases.filter((c) => c.id === opts.suite);
const provider = await providers[opts.provider](opts, runId);
const catalog = {
  activeProviderId: "test",
  activeModelId: "test-model",
  providers: [
    {
      id: "test",
      displayName: provider.name,
      enabled: true,
      models: [
        {
          id: "test-model",
          enabled: true,
          displayName: provider.displayName ?? provider.model,
          modelId: provider.model,
        },
      ],
    },
  ],
};

function metadata(settings) {
  const hashes = {};
  for (const file of [
    "src/soul/SOUL.md",
    "src/agent/context.ts",
    "src/agent/prompts/actions.txt",
    "src/agent/prompts/chat.txt",
    "src/agent/prompts/heartbeat.txt",
    "src/skills/builtins.ts",
    "evaluation/cases.mjs",
    "evaluation/measure.mjs",
  ])
    hashes[file] = sha(readFileSync(file));
  return {
    run_id: runId,
    started: new Date().toISOString(),
    commit: git("rev-parse", "HEAD"),
    branch: git("branch", "--show-current"),
    diff: git(
      "status",
      "--short",
      "--",
      "src",
      "src-tauri",
      "evaluation",
      "package.json",
    ),
    tracked_diff_sha256: sha(
      git(
        "diff",
        "HEAD",
        "--",
        "src",
        "src-tauri",
        "evaluation",
        "package.json",
      ),
    ),
    source: real ? "live" : "scripted",
    attempt: Number(opts.attempt),
    suite: opts.suite,
    setup: opts.suite === "seeded" ? "preseeded" : "synthetic",
    variant: opts.variant,
    provider: provider.name,
    model: provider.model,
    displayName: provider.displayName,
    sampling: {
      temperature: "default",
      seed: "default",
      max_tokens: provider.maxTokens ?? null,
    },
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    settings,
    soul_version: 1,
    hashes,
    tools: getBuiltinSkillCatalog(),
    cases: planned,
  };
}

test("replay synthetic Agent scenarios", async () => {
  expect(planned.length).toBeGreaterThan(0);
  expect(new Date(at("15:00")).getHours()).toBe(15);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  console.log("EVIDENCE", root);
  // Only markup parsing needs a DOM. Node owns HTTPS, AbortSignal and process I/O.
  const { window } = new JSDOM("");
  for (const key of ["Node", "Element", "DOMParser"])
    vi.stubGlobal(key, window[key]);
  const store = openStore();
  const call = store.call;
  let runtime, turn, model;
  const newRuntime = () =>
    createDesktopRuntime(
      (message, event) => {
        if (event && turn) turn.messages.push(message.content);
      },
      (_event, action) => turn.actions.push(action),
    );
  const snapshots = new Map();
  const counts = new Map();
  let failure;
  try {
    write("config.json", metadata(await call("get_app_settings")));
    vi.useFakeTimers({ toFake: ["Date"] });
    bridge.mockImplementation(async (cmd, args = {}) => {
      if (cmd === "get_soul") return { content: soul, soulVersion: 1 };
      if (cmd === "get_provider_catalog") return catalog;
      if (cmd === "is_chat_bubble_visible") return false;
      if (cmd === "report_heartbeat_stage") {
        turn.stages.push(args.update);
        return;
      }
      if (cmd === "complete_llm") {
        const r = args.request;
        const step = {
          eventId: r.eventId,
          step: r.traceMetadata.agentStep,
          memoryIds: r.traceMetadata.retrievedMemoryIds,
          injected: r.traceMetadata.injectedMemoryCount,
          // Observations are step-local. Never store a provider's reasoning or HTTP headers.
          observations: r.messages
            .filter((m) => m.content.startsWith("[SKILL OBSERVATION]\n"))
            .map((m) => JSON.parse(m.content.split("\n").slice(1).join("\n"))),
        };
        turn.steps.push(step);
        const t = performance.now();
        try {
          if (opts.suite === "pilot" && r.traceMetadata.agentStep > 1)
            throw Error("pilot stopped after one API request");
          const answer = await model.complete(r);
          Object.assign(step, {
            response: answer.content,
            usage: answer.usage ?? null,
            receipt: answer.receipt,
            finish: answer.finish,
            server_model: answer.serverModel,
          });
          return {
            content: answer.content,
            inputTokens: answer.usage?.prompt_tokens,
            outputTokens: answer.usage?.completion_tokens,
          };
        } catch (error) {
          step.error = String(error);
          throw error;
        } finally {
          step.elapsed_ms = Math.round(performance.now() - t);
        }
      }
      if (
        cmd === "trace_event" &&
        ["USER_MESSAGE", "AGENT_HEARTBEAT"].includes(args.trace.eventType)
      )
        turn.eventId = args.trace.id;
      if (cmd === "trace_action") turn.trace.push(args.trace);
      const value = await call(cmd, args);
      if (
        turn &&
        [
          "retrieve_memories",
          "write_memory",
          "edit_memory",
          "get_relationship_summary",
          "create_task_item",
          "list_task_items",
          "set_task_item_status",
          "delete_task_item",
          "create_note",
          "update_note",
          "delete_note",
          "search_notes",
        ].includes(cmd)
      ) {
        turn.operations.push({ cmd, args, value });
      }
      return value;
    });
    async function send(time, text, kind) {
      vi.setSystemTime(at(time));
      const state = await call("snapshot");
      turn = {
        at: time,
        input: text ?? "AGENT_HEARTBEAT",
        messages: [],
        actions: [],
        stages: [],
        trace: [],
        steps: [],
        operations: [],
      };
      model = real
        ? provider
        : scriptedProvider(...script(kind, text, state.tasks));
      const start = performance.now();
      try {
        if (text) await runtime.handleUserMessage(text);
        else
          await runtime.recordAgentHeartbeat({
            source: "scheduler",
            gateMode: "production",
            scheduledAt: Date.now(),
          });
      } catch (error) {
        turn.error = String(error);
      }
      turn.elapsed_ms = Math.round(performance.now() - start);
      turn.after = await call("snapshot");
      const finished = turn;
      turn = null;
      if (finished.steps.some((s) => s.error))
        finished.error ??= "provider failure";
      return finished;
    }
    for (const c of planned) {
      const group = c.group ?? c.id;
      const seedFile = `setup-${group}.json`;
      let seed = snapshots.get(group);
      if (!seed) {
        vi.setSystemTime(at("11:55"));
        await call("reset");
        runtime = newRuntime();
        seed = {
          index: snapshots.size,
          turns: [],
          reset: !c.warm,
          clear: !c.warm && !c.keepMessages,
        };
        for (const [time, text, kind] of c.setup) {
          if (c.seeded) {
            vi.setSystemTime(at(time));
            seed.prefill = await call("write_memory", {
              candidate: {
                content: text,
                sourceType: "user_explicit",
                sourceRef: "diagnostic",
              },
            });
            continue;
          }
          const step = await send(time, text, kind);
          seed.turns.push(step);
          if (step.error) break;
        }
        if (c.dnd)
          await call("update_app_settings", {
            settings: {
              ...(await call("get_app_settings")),
              doNotDisturb: true,
            },
          });
        if (seed.clear) await runtime.clearRecentConversation();
        if (seed.reset) await call("save", { index: seed.index });
        seed.state = await call("snapshot");
        snapshots.set(group, seed);
        write(seedFile, seed);
      }
      if (seed.reset) {
        await call("restore", { index: seed.index });
        runtime = newRuntime();
      }
      const before = await call("snapshot");
      expect(before).toEqual(seed.state);
      if (seed.clear) expect(before.messages).toEqual([]);
      const evidence = { setup: seedFile, before, turns: [], dispatch: [] };
      if (!seed.turns.some((t) => t.error)) {
        if (c.edit) evidence.turns.push(await send("12:10", c.edit, "save"));
        if ((c.ask || c.heartbeat) && !evidence.turns.some((t) => t.error))
          evidence.turns.push(
            await send(
              c.time ?? "12:20",
              c.ask,
              c.heartbeat ? "heartbeat" : c.script,
            ),
          );
        if (c.dispatch) {
          vi.setSystemTime(at(c.dispatch));
          for (const ready of [false, true, true]) {
            const result = await call("dispatch", { ready });
            evidence.dispatch.push({ ready, at: c.dispatch, ...result });
          }
        }
      }
      evidence.after = await call("snapshot");
      write(c.id + ".json", evidence);
      const row = measure(c, seed, evidence, runId, opts);
      appendFileSync(root + "/rows.jsonl", JSON.stringify(row) + "\n", {
        mode: 0o600,
      });
      counts.set(row.verdict, (counts.get(row.verdict) ?? 0) + 1);
      console.log(c.id, row.verdict, row.first_failure ?? "-", row.actual);
      const error = [...seed.turns, ...evidence.turns].find((t) => t.error);
      if (error) {
        failure = error.error;
        break;
      }
    }
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.close();
    await store.close();
  }
  const passed = counts.get("pass") ?? 0;
  const judged = passed + (counts.get("fail") ?? 0);
  const notRun =
    planned.length - [...counts.values()].reduce((total, n) => total + n, 0);
  console.log(
    `${real ? "Review live semantics separately" : "Mechanisms only"} | passed ${judged ? passed + "/" + judged : "n/a"} | judged ${judged}/${planned.length} | unclear ${counts.get("unclear") ?? 0} | blocked ${counts.get("blocked") ?? 0} | not run ${notRun + (counts.get("not_run") ?? 0)}`,
  );
  if (failure) throw Error(failure);
});

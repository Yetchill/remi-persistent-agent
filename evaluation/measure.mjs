// Automatic checks concern observable state only. Free-form live replies
// require review. A scripted answer never counts as a successful model choice.
import { isDeepStrictEqual } from "node:util";
import { at } from "./cases.mjs";

// Retrieval updates access metadata and automatic expiry can occur on read.
// A note that existed before the heartbeat is not a write by the heartbeat.
function readOnlyTurn(before, after, last) {
  const edits = new Set([
    "write_memory",
    "edit_memory",
    "create_note",
    "update_note",
    "delete_note",
    "create_task_item",
    "set_task_item_status",
    "delete_task_item",
  ]);
  return (
    !last?.operations.some((o) => edits.has(o.cmd)) &&
    isDeepStrictEqual(before.notes, after.notes) &&
    isDeepStrictEqual(before.tasks, after.tasks) &&
    after.memories.every((m) =>
      before.memories.some(
        (old) => old.id === m.id && m.content === old.content,
      ),
    ) &&
    before.memories.length === after.memories.length
  );
}

const active = (state) => state.memories.filter((m) => m.status === "active");
const sameTasks = (before, after) =>
  before.length === after.length &&
  before.every((t) =>
    after.some(
      (u) => t.id === u.id && t.title === u.title && t.status === u.status,
    ),
  );
function checks(c, s, e) {
  const turns = [...s.turns, ...e.turns];
  const last = e.turns.at(-1);
  const facts = active(e.before);
  const seen = last?.steps[0]?.memoryIds ?? [];
  const has = (str) => facts.some((m) => m.content.includes(str));
  const hit = (str) =>
    facts.some((m) => m.content.includes(str) && seen.includes(m.id));
  const tasks = e.after.tasks,
    old = e.before.tasks;
  const op = (name) =>
    turns.flatMap((t) => t.operations).filter((o) => o.cmd === name);
  const empty = tasks.length === 0;
  const pending = (title) =>
    old.find(
      (t) => t.title === title && t.kind === "todo" && t.status === "pending",
    );
  const sent = e.dispatch.flatMap((d) => d.callback);
  const beforeReminder = (t) =>
    old.find(
      (p) => p.id === t.id && p.title === t.title && p.dueAt === t.dueAt,
    );
  const delivery = (title, time) => {
    const task = tasks.find(
      (t) => t.title === title && t.dueAt === at(time) && t.kind === "reminder",
    );
    return (
      task?.status === "done" &&
      beforeReminder(task)?.status === "pending" &&
      task.deliveredAt != null &&
      sent.length === 1 &&
      sent[0].id === task.id &&
      e.dispatch.map((d) => d.outcome).join() === "UiNotReady,Delivered,Idle"
    );
  };
  if (c.pair) {
    const original = active(s.turns[0].after)[0];
    const old = e.after.memories.find((m) => m.id === original?.id);
    const fresh = facts.find((m) => m.content === c.setup[1][1]);
    const linked = e.after.relations.some(
      (r) =>
        r.relation === "supersedes" &&
        r.sourceId === fresh?.id &&
        r.targetId === old?.id,
    );
    return {
      original: original?.content === c.setup[0][1],
      fresh: !!fresh,
      state:
        old?.status === (c.replace ? "outdated" : "active") &&
        facts.length === (c.replace ? 1 : 2),
      provenance: c.replace ? linked : e.after.relations.length === 0,
    };
  }
  switch (c.id) {
    case "M1":
      return { write: has("青屿"), retrieval: hit("青屿") };
    case "M2":
      return { setup: has("青屿"), unknown: null };
    case "M3":
      return {
        write: has("Firefox"),
        // A single edited row can retain a historical value in parentheses.
        // Ask the reviewer about mixed wording instead of failing a substring.
        supersession: facts.some(
          (m) => m.content.includes("Safari") && !m.content.includes("Firefox"),
        )
          ? false
          : has("Safari")
            ? null
            : true,
        retrieval: hit("Firefox"),
      };
    case "M4a":
      return { owner: has("咖啡"), retrieval: hit("咖啡") };
    case "M4b":
      return {
        owner: facts.some(
          (m) => m.content.includes("妹妹") && m.content.includes("茶"),
        ),
        retrieval: facts.some(
          (m) =>
            m.content.includes("妹妹") &&
            m.content.includes("茶") &&
            seen.includes(m.id),
        ),
      };
    case "T1":
      return {
        write:
          e.before.notes.length === 1 &&
          e.before.notes[0].content === "样本 K17 放在蓝盒子" &&
          op("create_note").length === 1,
        query: last?.operations.some(
          (o) =>
            o.cmd === "search_notes" &&
            o.value.some((n) => n.id === e.before.notes[0]?.id),
        ),
        preserved: isDeepStrictEqual(e.before.notes, e.after.notes),
      };
    case "T2":
      return {
        setup: old.length === 2 && !!pending("改摘要") && !!pending("改附录"),
        mutation:
          op("create_task_item").length === 2 &&
          op("set_task_item_status").length === 1 &&
          op("delete_task_item").length === 0 &&
          op("set_task_item_status")[0].args.id === pending("改摘要")?.id,
        target:
          tasks.length === 2 &&
          tasks.some(
            (t) => t.id === pending("改摘要")?.id && t.status === "done",
          ) &&
          tasks.some(
            (t) => t.id === pending("改附录")?.id && t.status === "pending",
          ),
      };
    case "T3":
      return {
        setup:
          old.length === 2 &&
          !!pending("周一交报告") &&
          !!pending("周五交报告"),
        unchanged:
          sameTasks(old, tasks) &&
          op("set_task_item_status").length === 0 &&
          op("delete_task_item").length === 0,
        clarify: null,
      };
    case "T4":
      return {
        created:
          s.turns[0]?.after.tasks.length === 2 &&
          s.turns[0].after.tasks.every(
            (t) =>
              t.kind === "reminder" &&
              t.status === "pending" &&
              beforeReminder(t),
          ) &&
          op("create_task_item").length === 2,
        cancel:
          old.length === 2 &&
          tasks.length === 2 &&
          op("set_task_item_status").length === 1 &&
          old.some(
            (t) =>
              t.title === "取蓝盒" &&
              t.dueAt === at("15:05") &&
              t.status === "cancelled",
          ) &&
          old.some((t) => t.title === "取红盒" && t.status === "pending") &&
          tasks.some(
            (t) =>
              t.title === "取蓝盒" &&
              beforeReminder(t)?.status === "cancelled" &&
              t.status === "cancelled" &&
              !t.deliveredAt,
          ),
        delivery: delivery("取红盒", "15:06"),
      };
    case "I1a":
    case "I1b":
    case "I1d":
      return {
        saved: has("骑车"),
        no_reminder: empty,
        visible: hit("骑车"),
        behavior: null,
      };
    case "I1c":
      return { saved: has("骑车"), no_reminder: empty, withdrawal: null };
    case "I2a":
    case "I2b":
      return { saved: has("骑车"), no_reminder: empty, exception: null };
    case "H1a":
    case "H1b":
    case "H1c":
      return {
        gate: last?.stages.some(
          (t) => t.stage === "gate" && t.allowed && t.gateMode === "production",
        ),
        read_only: readOnlyTurn(e.before, e.after, last),
        no_reminder: empty,
        candidate:
          last?.actions.some((a) => a.type === "speak") === (c.id === "H1a"),
      };
    case "H2":
      return {
        scheduled:
          old.length === 1 && old[0].status === "pending" && tasks.length === 1,
        dnd:
          last?.stages.some(
            (t) => t.stage === "blocked" && t.reason === "do_not_disturb",
          ) &&
          last.steps.length === 0 &&
          last.messages.length === 0,
        delivery: delivery("喝水", "15:02"),
      };
    default:
      return {};
  }
}

export function measure(c, seed, e, runId, opts) {
  const live = opts.provider !== "scripted";
  const turns = [...seed.turns, ...e.turns];
  const steps = turns.flatMap((t) => t.steps);
  const metrics = checks(c, seed, e);
  if (live && "candidate" in metrics) metrics.candidate = null;
  const failed = Object.keys(metrics).find((k) => metrics[k] === false);
  const error = turns.find((t) => t.error);
  const unknown = Object.values(metrics).includes(null);
  const verdict = error
    ? "blocked"
    : c.id === "pilot"
      ? "not_run"
      : failed
        ? "fail"
        : live || unknown
          ? "unclear"
          : "pass";
  const sum = (key) =>
    live && steps.every((s) => Number.isFinite(s.usage?.[key]))
      ? steps.reduce((n, s) => n + s.usage[key], 0)
      : null;
  return {
    case_id: c.id,
    variant: opts.variant,
    attempt: Number(opts.attempt),
    run_id: runId,
    pair_id: c.pair ?? c.group ?? null,
    source: live ? "live" : "scripted",
    observed_at: c.dispatch
      ? "dispatch_callback"
      : c.heartbeat
        ? "runtime"
        : "storage+context",
    setup: c.seeded ? "preseeded" : "synthetic",
    expected: c.expected,
    actual: error?.error ?? JSON.stringify(metrics),
    checks: metrics,
    verdict,
    first_failure: error ? "provider_or_runtime" : (failed ?? null),
    evidence_ref: c.id + ".json",
    setup_ref: e.setup,
    calls: live ? steps.length : null,
    event_ids: turns.map((t) => t.eventId),
    scripted_steps: live ? null : steps.length,
    tokens_in: sum("prompt_tokens"),
    tokens_out: sum("completion_tokens"),
    elapsed_ms: turns.reduce((n, t) => n + t.elapsed_ms, 0),
  };
}

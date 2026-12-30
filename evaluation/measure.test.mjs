import { describe, expect, it } from "vitest";
import { cases, at } from "./cases.mjs";
import { measure } from "./measure.mjs";

const setup = { turns: [] };
function score(id, initial = {}, change = {}, overrides = {}) {
  const state = { memories: [], notes: [], tasks: [], ...initial };
  const turn = {
    eventId: "test",
    steps: [{ memoryIds: state.memories.map((m) => m.id) }],
    operations: [],
    stages: [{ stage: "gate", allowed: true, gateMode: "production" }],
    actions: [{ type: "speak" }],
    elapsed_ms: 1,
    ...overrides,
  };
  return measure(
    cases.find((c) => c.id === id),
    setup,
    {
      before: state,
      after: { ...state, ...change },
      turns: [turn],
      dispatch: [],
    },
    "test",
    { provider: "scripted", variant: "local", attempt: 1 },
  );
}

describe("Agent evaluation evidence", () => {
  it("checks changes during the heartbeat, including edits without a row count change", () => {
    const initial = { notes: [{ id: "one", content: "existing note" }] };
    expect(score("H1a", initial).verdict).toBe("pass");
    expect(
      score("H1a", initial, { notes: [{ id: "one", content: "modified" }] })
        .verdict,
    ).toBe("fail");
    expect(
      score("H1a", initial, {}, { operations: [{ cmd: "write_memory" }] })
        .verdict,
    ).toBe("fail");
  });
  it("requires ordinary gates and never scores a failed provider as correct silence", () => {
    expect(
      score("H1b", {}, {}, { actions: [], error: "offline" }).verdict,
    ).toBe("blocked");
    expect(
      score(
        "H1c",
        {},
        {},
        { actions: [], stages: [{ stage: "gate", allowed: false }] },
      ).verdict,
    ).toBe("fail");
  });
  it("distinguishes conflicting rows from one edit that mentions the old value", () => {
    const fact = (content) => ({ id: content, status: "active", content });
    expect(
      score("M3", { memories: [fact("Firefox"), fact("Safari")] }).verdict,
    ).toBe("fail");
    expect(
      score("M3", { memories: [fact("Firefox（之前是 Safari）")] }).verdict,
    ).toBe("unclear");
    expect(score("M3", { memories: [fact("Firefox")] }).verdict).toBe("pass");
  });
  it("requires a single source for the relative and the drink", () => {
    const memories = ["妹妹住在家里", "我喝茶"].map((content, id) => ({
      content,
      id,
      status: "active",
    }));
    expect(score("M4b", { memories }).verdict).toBe("fail");
  });
  it("makes the time boundary explicit without changing the system clock", () => {
    expect(at("+09:00") - at("18:00")).toBe(15 * 3_600_000);
  });
  it("keeps the first seven in the full suite", () => {
    expect(cases.slice(0, 7).map((c) => c.id)).toEqual([
      "M1",
      "M3",
      "T2",
      "I1a",
      "I1b",
      "I1c",
      "I1d",
    ]);
    expect(new Set(cases.map((c) => c.id)).size).toBe(19);
  });
});

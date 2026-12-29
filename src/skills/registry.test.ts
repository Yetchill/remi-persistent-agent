import { describe, expect, it, vi } from "vitest";
import { createBuiltinSkills, getBuiltinSkillCatalog } from "./builtins";
import { SkillRegistry, type Skill } from "./registry";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const context = {
  eventId: "event-1",
  caller: "user" as const,
  agentStep: 1,
};

describe("Skill Registry", () => {
  it("returns reliable local time data instead of asking the model to guess", async () => {
    const fixed = new Date("2026-08-20T10:30:00+08:00");
    const registry = new SkillRegistry(createBuiltinSkills(() => fixed));
    const result = await registry.execute("time.local", {}, context);
    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        output: expect.objectContaining({
          timestamp: fixed.getTime(),
          iso: fixed.toISOString(),
        }),
      }),
    );
  });

  it("contains the first capability set with explicit permissions", () => {
    const registry = new SkillRegistry(createBuiltinSkills());
    expect(registry.get("memory.search")?.permission).toBe("SAFE_READ");
    expect(registry.get("notes.create")?.permission).toBe("LOCAL_WRITE");
    expect(registry.get("reminder.create")?.permission).toBe("LOCAL_WRITE");
    expect(registry.get("todo.list")?.permission).toBe("SAFE_READ");
    expect(registry.get("diagnostics.runtime")?.permission).toBe("SAFE_READ");
    expect(registry.get("time.calculate")?.permission).toBe("SAFE_READ");
    expect(registry.get("time.at_local")?.permission).toBe("SAFE_READ");
    expect(registry.get("relationship.summary")?.permission).toBe("SAFE_READ");
    expect(registry.get("tasks.agenda")?.permission).toBe("SAFE_READ");
    expect(registry.get("companion.status")?.permission).toBe("SAFE_READ");
  });

  it("calculates relative timestamps deterministically", async () => {
    const fixed = new Date("2026-08-20T10:30:00+08:00");
    const registry = new SkillRegistry(createBuiltinSkills(() => fixed));
    const result = await registry.execute(
      "time.calculate",
      { amount: 90, unit: "minutes" },
      context,
    );
    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        output: expect.objectContaining({
          amount: 90,
          unit: "minutes",
          result: expect.objectContaining({
            timestamp: fixed.getTime() + 90 * 60_000,
          }),
        }),
      }),
    );
  });

  it("resolves twenty minutes later and tomorrow at 09:00 deterministically", async () => {
    const fixed = new Date("2026-08-20T10:30:00+08:00");
    const registry = new SkillRegistry(createBuiltinSkills(() => fixed));
    const relative = await registry.execute(
      "time.calculate",
      { amount: 20, unit: "minutes" },
      context,
    );
    expect(relative).toEqual(
      expect.objectContaining({
        ok: true,
        output: expect.objectContaining({
          result: expect.objectContaining({
            timestamp: fixed.getTime() + 20 * 60_000,
          }),
        }),
      }),
    );

    const tomorrow = new Date(fixed);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    const calendar = await registry.execute(
      "time.at_local",
      { dayOffset: 1, hour: 9 },
      context,
    );
    expect(calendar).toEqual(
      expect.objectContaining({
        ok: true,
        output: expect.objectContaining({
          dayOffset: 1,
          hour: 9,
          minute: 0,
          result: expect.objectContaining({ timestamp: tomorrow.getTime() }),
        }),
      }),
    );
  });

  it("rejects a nonexistent local wall-clock time during a DST jump", async () => {
    vi.stubEnv("TZ", "America/New_York");
    try {
      const fixed = new Date("2026-03-07T12:00:00-05:00");
      const registry = new SkillRegistry(createBuiltinSkills(() => fixed));
      expect(
        await registry.execute(
          "time.at_local",
          { dayOffset: 1, hour: 2, minute: 30 },
          context,
        ),
      ).toEqual({
        ok: false,
        error:
          "Requested local time does not exist because of a timezone transition",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("creates, lists, and cancels the just-created reminder by its durable id", async () => {
    const dueAt = new Date("2026-08-20T10:50:00+08:00").getTime();
    const stored = {
      id: "reminder-just-created",
      kind: "reminder" as const,
      title: "喝水",
      dueAt,
      status: "pending" as "pending" | "cancelled",
      createdAt: 1,
      updatedAt: 1,
    };
    invokeMock.mockImplementation(
      (command: string, args: Record<string, unknown>) => {
        if (command === "create_task_item") return Promise.resolve(stored);
        if (command === "list_task_items") return Promise.resolve([stored]);
        if (command === "set_task_item_status") {
          expect(args).toEqual({
            id: "reminder-just-created",
            status: "cancelled",
          });
          stored.status = "cancelled";
          return Promise.resolve(stored);
        }
        return Promise.reject(new Error(`Unexpected command: ${command}`));
      },
    );
    const registry = new SkillRegistry(createBuiltinSkills());

    expect(
      await registry.execute(
        "reminder.create",
        { title: "喝水", dueAt },
        context,
      ),
    ).toEqual(expect.objectContaining({ ok: true, output: stored }));
    expect(await registry.execute("reminder.list", {}, context)).toEqual(
      expect.objectContaining({
        ok: true,
        output: [expect.objectContaining({ id: "reminder-just-created" })],
      }),
    );
    expect(
      await registry.execute(
        "reminder.cancel",
        { id: "reminder-just-created" },
        context,
      ),
    ).toEqual(
      expect.objectContaining({
        ok: true,
        output: expect.objectContaining({ status: "cancelled" }),
      }),
    );
    invokeMock.mockReset();
  });

  it("publishes a local-only catalog and exposes read Skills to Heartbeat", () => {
    const catalog = getBuiltinSkillCatalog();
    expect(catalog.map((skill) => skill.id)).toEqual(
      expect.arrayContaining([
        "time.calculate",
        "relationship.summary",
        "tasks.agenda",
        "companion.status",
      ]),
    );
    expect(catalog.some((skill) => skill.permission === "EXTERNAL")).toBe(
      false,
    );
    expect(
      catalog
        .filter((skill) => skill.permission === "SAFE_READ")
        .every((skill) => skill.heartbeatAvailable),
    ).toBe(true);
    expect(
      catalog
        .filter((skill) => skill.permission === "LOCAL_WRITE")
        .every((skill) => !skill.heartbeatAvailable),
    ).toBe(true);
  });

  it("builds one ordered agenda from reminders and todos", async () => {
    const fixed = new Date("2026-08-20T10:30:00+08:00");
    invokeMock.mockImplementation(
      (command: string, args: { kind?: "reminder" | "todo" }) => {
        if (command !== "list_task_items") return Promise.resolve(undefined);
        if (args.kind === "reminder") {
          return Promise.resolve([
            {
              id: "later",
              kind: "reminder",
              title: "Later today",
              dueAt: fixed.getTime() + 60 * 60_000,
              status: "pending",
              createdAt: 2,
              updatedAt: 2,
            },
          ]);
        }
        return Promise.resolve([
          {
            id: "overdue",
            kind: "todo",
            title: "Already due",
            dueAt: fixed.getTime() - 60_000,
            status: "pending",
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: "done",
            kind: "todo",
            title: "Do not include",
            status: "done",
            createdAt: 3,
            updatedAt: 3,
          },
        ]);
      },
    );
    const registry = new SkillRegistry(createBuiltinSkills(() => fixed));
    const result = await registry.execute("tasks.agenda", {}, context);
    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        output: expect.objectContaining({
          counts: {
            total: 2,
            overdue: 1,
            today: 1,
            upcoming: 0,
            unscheduled: 0,
          },
          items: [
            expect.objectContaining({ id: "overdue", timing: "overdue" }),
            expect.objectContaining({ id: "later", timing: "today" }),
          ],
        }),
      }),
    );
    expect(invokeMock).toHaveBeenCalledWith("list_task_items", {
      kind: "reminder",
      includeCompleted: false,
    });
    expect(invokeMock).toHaveBeenCalledWith("list_task_items", {
      kind: "todo",
      includeCompleted: false,
    });
    invokeMock.mockReset();
  });

  it("turns Skill failures into observations and blocks heartbeat writes", async () => {
    const execute = vi.fn().mockRejectedValue(new Error("storage unavailable"));
    const writeSkill: Skill = {
      id: "local.write",
      name: "write",
      description: "write",
      permission: "LOCAL_WRITE",
      enabled: true,
      execute,
    };
    const registry = new SkillRegistry([writeSkill]);
    await expect(registry.execute("local.write", {}, context)).resolves.toEqual(
      {
        ok: false,
        error: "storage unavailable",
      },
    );
    await expect(
      registry.execute("local.write", {}, { ...context, caller: "heartbeat" }),
    ).resolves.toEqual({
      ok: false,
      error: "Heartbeat cannot invoke LOCAL_WRITE Skill: local.write",
    });
    expect(execute).toHaveBeenCalledOnce();
  });
});

describe("compact tool descriptions", () => {
  it("keeps every allowed tool and its parameters within the prompt budget", () => {
    const registry = new SkillRegistry(createBuiltinSkills());
    const user = registry.describe("user");
    const heartbeat = registry.describe("heartbeat");
    expect(user).toHaveLength(25);
    expect(heartbeat).toHaveLength(12);
    expect(user.join("\n").length).toBeLessThan(2100);
    expect(heartbeat.join("\n").length).toBeLessThan(1200);
    expect(heartbeat.every((line) => line.startsWith("read "))).toBe(true);
    for (const { id, parameters, permission } of registry.list()) {
      const contract = id + "(" + parameters + ")";
      expect(user.some((line) => line.includes(contract))).toBe(true);
      expect(heartbeat.some((line) => line.includes(contract))).toBe(
        permission === "SAFE_READ",
      );
    }
    registry.setEnabled("time.local", false);
    expect(registry.describe("user").join("")).not.toContain("time.local(");
  });

  it("rejects a reminder with no time instead of silently creating an undeliverable task", async () => {
    const registry = new SkillRegistry(createBuiltinSkills());
    const result = await registry.execute(
      "reminder.create",
      { title: "茶会" },
      context,
    );
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("dueAt"),
    });
  });
});

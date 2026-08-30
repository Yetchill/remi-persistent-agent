import { invoke } from "@tauri-apps/api/core";
import {
  createNote,
  createTaskItem,
  deleteNote,
  deleteTaskItem,
  listTaskItems,
  searchNotes,
  setTaskItemStatus,
  updateNote,
  type TaskItem,
} from "../items/items";
import { editMemory, getMemoryDetail, writeMemory } from "../memory/manager";
import { getRelationshipSummary, retrieveMemories } from "../memory/retrieval";
import { getPetState } from "../pet/petState";
import { getProviderCatalog } from "../providers/config";
import {
  getAppSettings,
  getRuntimeOverview,
  type HeartbeatDiagnostics,
} from "../settings/settings";
import { SkillRegistry, type Skill, type SkillPermission } from "./registry";

function stringInput(input: Record<string, unknown>, key: string) {
  const value = input[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${key} must be a non-empty string`);
  }
  return value.trim();
}

function optionalLimit(input: Record<string, unknown>, fallback = 10) {
  const value = input.limit;
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(50, Math.max(1, Math.round(value)))
    : fallback;
}

const objectSchema = (
  properties: Record<string, unknown>,
  required: string[] = [],
) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

function numberInput(input: Record<string, unknown>, key: string) {
  const value = input[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${key} must be a finite number`);
  }
  return value;
}

function dateSnapshot(date: Date) {
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid date");
  return {
    timestamp: date.getTime(),
    iso: date.toISOString(),
    local: new Intl.DateTimeFormat(undefined, {
      dateStyle: "full",
      timeStyle: "long",
    }).format(date),
    date: date.toLocaleDateString(),
    time: date.toLocaleTimeString(),
    weekday: new Intl.DateTimeFormat(undefined, {
      weekday: "long",
    }).format(date),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

type AgendaItem = TaskItem & {
  timing: "overdue" | "today" | "upcoming" | "unscheduled";
  dueInMs?: number;
  due?: ReturnType<typeof dateSnapshot>;
};

export function createBuiltinSkills(
  now: () => Date = () => new Date(),
): Skill[] {
  return [
    {
      id: "time.local",
      name: "Local Time",
      description: "Get the reliable local date, time, weekday, and timezone.",
      inputSchema: objectSchema({}),
      permission: "SAFE_READ",
      enabled: true,
      async execute() {
        return dateSnapshot(now());
      },
    },
    {
      id: "time.calculate",
      name: "Time Arithmetic",
      description:
        "Reliably add or subtract minutes, hours, days, or weeks and return an exact local timestamp. Use time.local first when the base time matters.",
      inputSchema: objectSchema(
        {
          baseTimestamp: {
            type: "number",
            description: "Optional epoch milliseconds; defaults to now.",
          },
          amount: { type: "number", minimum: -3650, maximum: 3650 },
          unit: { enum: ["minutes", "hours", "days", "weeks"] },
        },
        ["amount", "unit"],
      ),
      permission: "SAFE_READ",
      enabled: true,
      async execute(input) {
        const amount = numberInput(input, "amount");
        if (Math.abs(amount) > 3650) {
          throw new Error("amount must be between -3650 and 3650");
        }
        const unit = stringInput(input, "unit");
        const multipliers: Record<string, number> = {
          minutes: 60_000,
          hours: 3_600_000,
          days: 86_400_000,
          weeks: 604_800_000,
        };
        const multiplier = multipliers[unit];
        if (!multiplier) {
          throw new Error("unit must be minutes, hours, days, or weeks");
        }
        const base =
          typeof input.baseTimestamp === "number"
            ? new Date(numberInput(input, "baseTimestamp"))
            : now();
        const result = new Date(base.getTime() + amount * multiplier);
        return {
          base: dateSnapshot(base),
          amount,
          unit,
          result: dateSnapshot(result),
        };
      },
    },
    {
      id: "time.at_local",
      name: "Local Calendar Time",
      description:
        "Resolve a wall-clock time on today or a future local calendar day. Use this for phrases such as tomorrow at 9 instead of guessing an epoch timestamp. Nonexistent DST times are rejected; repeated times use the platform's earlier compatible offset.",
      inputSchema: objectSchema(
        {
          baseTimestamp: {
            type: "number",
            description: "Optional epoch milliseconds; defaults to now.",
          },
          dayOffset: { type: "number", minimum: 0, maximum: 3650 },
          hour: { type: "number", minimum: 0, maximum: 23 },
          minute: { type: "number", minimum: 0, maximum: 59 },
        },
        ["dayOffset", "hour"],
      ),
      permission: "SAFE_READ",
      enabled: true,
      async execute(input) {
        const dayOffset = Math.trunc(numberInput(input, "dayOffset"));
        const hour = Math.trunc(numberInput(input, "hour"));
        const minute =
          typeof input.minute === "number"
            ? Math.trunc(numberInput(input, "minute"))
            : 0;
        if (dayOffset < 0 || dayOffset > 3650) {
          throw new Error("dayOffset must be between 0 and 3650");
        }
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
          throw new Error("hour/minute is outside local clock range");
        }
        const base =
          typeof input.baseTimestamp === "number"
            ? new Date(numberInput(input, "baseTimestamp"))
            : now();
        if (!Number.isFinite(base.getTime())) throw new Error("Invalid date");
        const result = new Date(base);
        result.setDate(result.getDate() + dayOffset);
        const requestedDate = {
          year: result.getFullYear(),
          month: result.getMonth(),
          day: result.getDate(),
        };
        result.setHours(hour, minute, 0, 0);
        if (
          result.getFullYear() !== requestedDate.year ||
          result.getMonth() !== requestedDate.month ||
          result.getDate() !== requestedDate.day ||
          result.getHours() !== hour ||
          result.getMinutes() !== minute ||
          result.getSeconds() !== 0 ||
          result.getMilliseconds() !== 0
        ) {
          throw new Error(
            "Requested local time does not exist because of a timezone transition",
          );
        }
        return {
          base: dateSnapshot(base),
          dayOffset,
          hour,
          minute,
          disambiguation: "compatible_earlier_for_repeated_time",
          result: dateSnapshot(result),
        };
      },
    },
    {
      id: "memory.search",
      name: "Memory Search",
      description:
        "Search active long-term memory. Empty results mean Remi does not know.",
      inputSchema: objectSchema(
        {
          query: { type: "string" },
          limit: { type: "number", minimum: 1, maximum: 20 },
        },
        ["query"],
      ),
      permission: "SAFE_READ",
      enabled: true,
      execute: (input) =>
        retrieveMemories(stringInput(input, "query"), optionalLimit(input, 6)),
    },
    {
      id: "memory.inspect",
      name: "Memory Source Inspection",
      description:
        "Inspect one memory's provenance, relations, and lifecycle operations by id.",
      inputSchema: objectSchema({ memoryId: { type: "string" } }, ["memoryId"]),
      permission: "SAFE_READ",
      enabled: true,
      execute: (input) => getMemoryDetail(stringInput(input, "memoryId")),
    },
    {
      id: "relationship.summary",
      name: "Relationship Summary",
      description:
        "Read Remi's current grounded relationship summary for continuity without inventing shared history.",
      inputSchema: objectSchema({}),
      permission: "SAFE_READ",
      enabled: true,
      async execute() {
        return { summary: await getRelationshipSummary() };
      },
    },
    {
      id: "memory.save",
      name: "Memory Save",
      description:
        "Save a durable user fact through the existing memory lifecycle.",
      inputSchema: objectSchema(
        {
          content: { type: "string" },
          sourceType: { enum: ["user_explicit", "agent_inferred"] },
        },
        ["content"],
      ),
      permission: "LOCAL_WRITE",
      enabled: true,
      execute(input, context) {
        const explicit =
          input.sourceType === "user_explicit" && context.userText;
        return writeMemory(
          explicit ? context.userText! : stringInput(input, "content"),
          context.eventId,
          explicit ? "user_explicit" : "agent_inferred",
        );
      },
    },
    {
      id: "memory.update",
      name: "Memory Correction",
      description:
        "Correct an existing memory by id while preserving correction provenance.",
      inputSchema: objectSchema(
        { memoryId: { type: "string" }, content: { type: "string" } },
        ["memoryId", "content"],
      ),
      permission: "LOCAL_WRITE",
      enabled: true,
      execute: (input) =>
        editMemory(stringInput(input, "memoryId"), {
          content: stringInput(input, "content"),
        }),
    },
    {
      id: "notes.create",
      name: "Create Note",
      description:
        "Persist an explicit user note, separate from inferred memory.",
      inputSchema: objectSchema({ content: { type: "string" } }, ["content"]),
      permission: "LOCAL_WRITE",
      enabled: true,
      execute: (input) => createNote(stringInput(input, "content")),
    },
    {
      id: "notes.search",
      name: "Search Notes",
      description: "Search or list explicit persistent notes.",
      inputSchema: objectSchema({
        query: { type: "string" },
        limit: { type: "number" },
      }),
      permission: "SAFE_READ",
      enabled: true,
      execute: (input) =>
        searchNotes(
          typeof input.query === "string" ? input.query : "",
          optionalLimit(input, 20),
        ),
    },
    {
      id: "notes.update",
      name: "Update Note",
      description: "Update a persistent note by id.",
      inputSchema: objectSchema(
        { id: { type: "string" }, content: { type: "string" } },
        ["id", "content"],
      ),
      permission: "LOCAL_WRITE",
      enabled: true,
      execute: (input) =>
        updateNote(stringInput(input, "id"), stringInput(input, "content")),
    },
    {
      id: "notes.delete",
      name: "Delete Note",
      description: "Delete a persistent note by id.",
      inputSchema: objectSchema({ id: { type: "string" } }, ["id"]),
      permission: "LOCAL_WRITE",
      enabled: true,
      execute: (input) => deleteNote(stringInput(input, "id")),
    },
    {
      id: "tasks.agenda",
      name: "Task Agenda",
      description:
        "Read one chronological agenda across pending reminders and todos, grouped as overdue, today, upcoming, or unscheduled.",
      inputSchema: objectSchema({
        limit: { type: "number", minimum: 1, maximum: 50 },
      }),
      permission: "SAFE_READ",
      enabled: true,
      async execute(input) {
        const generatedAt = now();
        const [reminders, todos] = await Promise.all([
          listTaskItems("reminder", false),
          listTaskItems("todo", false),
        ]);
        const startOfTomorrow = new Date(generatedAt);
        startOfTomorrow.setHours(24, 0, 0, 0);
        const agenda = [...reminders, ...todos]
          .filter((item) => item.status === "pending")
          .map<AgendaItem>((item) => {
            if (item.dueAt == null) {
              return { ...item, timing: "unscheduled" };
            }
            const dueInMs = item.dueAt - generatedAt.getTime();
            return {
              ...item,
              timing:
                dueInMs < 0
                  ? "overdue"
                  : item.dueAt < startOfTomorrow.getTime()
                    ? "today"
                    : "upcoming",
              dueInMs,
              due: dateSnapshot(new Date(item.dueAt)),
            };
          })
          .sort((left, right) => {
            if (left.dueAt == null && right.dueAt == null) {
              return left.createdAt - right.createdAt;
            }
            if (left.dueAt == null) return 1;
            if (right.dueAt == null) return -1;
            return left.dueAt - right.dueAt;
          });
        const items = agenda.slice(0, optionalLimit(input, 20));
        return {
          generatedAt: dateSnapshot(generatedAt),
          counts: {
            total: agenda.length,
            overdue: agenda.filter((item) => item.timing === "overdue").length,
            today: agenda.filter((item) => item.timing === "today").length,
            upcoming: agenda.filter((item) => item.timing === "upcoming")
              .length,
            unscheduled: agenda.filter((item) => item.timing === "unscheduled")
              .length,
          },
          returned: items.length,
          items,
        };
      },
    },
    ...taskSkills("reminder"),
    ...taskSkills("todo"),
    {
      id: "companion.status",
      name: "Companion Status",
      description:
        "Read Remi's current mood, activity, energy, goal, and local interaction policies without controlling the computer.",
      inputSchema: objectSchema({}),
      permission: "SAFE_READ",
      enabled: true,
      async execute() {
        const [petState, settings] = await Promise.all([
          getPetState(),
          getAppSettings(),
        ]);
        return {
          petState,
          interactionPolicy: {
            proactiveInteraction: settings.proactiveInteraction,
            agentHeartbeat: settings.agentHeartbeat,
            doNotDisturb: settings.doNotDisturb,
            quietHoursEnabled: settings.quietHoursEnabled,
            quietHoursStart: settings.quietHoursStart,
            quietHoursEnd: settings.quietHoursEnd,
          },
        };
      },
    },
    {
      id: "diagnostics.runtime",
      name: "Runtime Diagnostics",
      description:
        "Inspect heartbeat, scheduler, provider, memory, cooldown, and runtime state.",
      inputSchema: objectSchema({}),
      permission: "SAFE_READ",
      enabled: true,
      async execute() {
        const [heartbeat, runtime, catalog] = await Promise.all([
          invoke<HeartbeatDiagnostics>("get_heartbeat_diagnostics"),
          getRuntimeOverview(),
          getProviderCatalog(),
        ]);
        const provider = catalog.providers.find(
          (item) => item.id === catalog.activeProviderId,
        );
        const model = provider?.models.find(
          (item) => item.id === catalog.activeModelId,
        );
        return {
          heartbeat,
          provider: provider?.displayName,
          model: model?.displayName,
          memory: {
            total: runtime.memoryCount,
            semantic: runtime.semanticCount,
            episodic: runtime.episodicCount,
            relationship: runtime.relationshipCount,
          },
          recentTraceRows: runtime.traceCount,
          recentSkillCalls: runtime.recentSkillCalls,
          recentFailures: runtime.recentFailures,
        };
      },
    },
  ];
}

function taskSkills(kind: TaskItem["kind"]): Skill[] {
  const label = kind === "reminder" ? "Reminder" : "Todo";
  return [
    {
      id: `${kind}.create`,
      name: `Create ${label}`,
      description: `Persist a ${kind}. Use time.calculate for elapsed durations and time.at_local for calendar phrases such as tomorrow at 9. dueAt is epoch milliseconds.`,
      inputSchema: objectSchema(
        { title: { type: "string" }, dueAt: { type: "number" } },
        ["title"],
      ),
      permission: "LOCAL_WRITE",
      enabled: true,
      execute: (input) =>
        createTaskItem(
          kind,
          stringInput(input, "title"),
          typeof input.dueAt === "number" ? input.dueAt : undefined,
        ),
    },
    {
      id: `${kind}.list`,
      name: `List ${label}s`,
      description: `List pending ${kind}s, including due timestamps.`,
      inputSchema: objectSchema({ includeCompleted: { type: "boolean" } }),
      permission: "SAFE_READ",
      enabled: true,
      execute: (input) => listTaskItems(kind, input.includeCompleted === true),
    },
    {
      id: `${kind}.complete`,
      name: `Complete ${label}`,
      description: `Mark a ${kind} done by id.`,
      inputSchema: objectSchema({ id: { type: "string" } }, ["id"]),
      permission: "LOCAL_WRITE",
      enabled: true,
      execute: (input) => setTaskItemStatus(stringInput(input, "id"), "done"),
    },
    {
      id: `${kind}.cancel`,
      name: `Cancel ${label}`,
      description: `Cancel a ${kind} by id without erasing its history. If the user says the latest or just-created ${kind}, list pending ${kind}s first and use the matching id.`,
      inputSchema: objectSchema({ id: { type: "string" } }, ["id"]),
      permission: "LOCAL_WRITE",
      enabled: true,
      execute: (input) =>
        setTaskItemStatus(stringInput(input, "id"), "cancelled"),
    },
    {
      id: `${kind}.delete`,
      name: `Delete ${label}`,
      description: `Permanently delete a ${kind} by id.`,
      inputSchema: objectSchema({ id: { type: "string" } }, ["id"]),
      permission: "LOCAL_WRITE",
      enabled: true,
      execute: (input) => deleteTaskItem(stringInput(input, "id")),
    },
  ];
}

export function createDesktopSkillRegistry() {
  return new SkillRegistry(createBuiltinSkills());
}

export type BuiltinSkillCatalogEntry = {
  id: string;
  name: string;
  description: string;
  permission: SkillPermission;
  heartbeatAvailable: boolean;
};

export function getBuiltinSkillCatalog(): BuiltinSkillCatalogEntry[] {
  return createBuiltinSkills().map((skill) => ({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    permission: skill.permission,
    heartbeatAvailable: skill.permission === "SAFE_READ",
  }));
}

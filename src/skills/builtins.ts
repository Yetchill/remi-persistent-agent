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
import { groundMemory } from "../memory/grounding";
import { editMemory, getMemoryDetail, writeMemory } from "../memory/manager";
import { getRelationshipSummary, retrieveMemories } from "../memory/retrieval";
import { getPetState } from "../pet/petState";
import { activeSelection, getProviderCatalog } from "../providers/config";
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
      name: "本地时间",
      description: "Local date, weekday and time zone.",
      parameters: "",
      permission: "SAFE_READ",
      async execute() {
        return dateSnapshot(now());
      },
    },
    {
      id: "time.calculate",
      name: "时间推算",
      description: "Add a duration to now or a base timestamp.",
      parameters:
        "amount:number, unit:minutes|hours|days|weeks, baseTimestamp?:ms",
      permission: "SAFE_READ",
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
      name: "指定日期",
      description: "Local calendar time. Tomorrow 9am = dayOffset 1, hour 9.",
      parameters:
        "dayOffset:number, hour:number, minute?:number, baseTimestamp?:ms",
      permission: "SAFE_READ",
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
      name: "查找记忆",
      description: "Only active memories. No hits means unknown.",
      parameters: "query:string, limit?:number",
      permission: "SAFE_READ",
      execute: (input) =>
        retrieveMemories(stringInput(input, "query"), optionalLimit(input, 6)),
    },
    {
      id: "memory.inspect",
      name: "记忆来源",
      description: "Read source and changes.",
      parameters: "memoryId:string",
      permission: "SAFE_READ",
      execute: (input) => getMemoryDetail(stringInput(input, "memoryId")),
    },
    {
      id: "relationship.summary",
      name: "关系摘要",
      description: "Read shared history.",
      parameters: "",
      permission: "SAFE_READ",
      async execute() {
        return { summary: await getRelationshipSummary() };
      },
    },
    {
      id: "memory.save",
      name: "保存记忆",
      description: "Save a lasting fact with its source.",
      parameters: "content:string, sourceType?:user_explicit|agent_inferred",
      permission: "LOCAL_WRITE",
      execute(input, context) {
        const { content, sourceType } = groundMemory(
          input.content,
          input.sourceType,
          context.userText,
        );
        return writeMemory(content, context.eventId, sourceType);
      },
    },
    {
      id: "memory.update",
      name: "更正记忆",
      description: "Correct a known memory.",
      parameters: "memoryId:string, content:string",
      permission: "LOCAL_WRITE",
      execute: (input) =>
        editMemory(stringInput(input, "memoryId"), {
          content: stringInput(input, "content"),
        }),
    },
    {
      id: "notes.create",
      name: "新建笔记",
      description: "Save an explicit note.",
      parameters: "content:string",
      permission: "LOCAL_WRITE",
      execute: (input) => createNote(stringInput(input, "content")),
    },
    {
      id: "notes.search",
      name: "搜索笔记",
      description: "List or search notes.",
      parameters: "query?:string, limit?:number",
      permission: "SAFE_READ",
      execute: (input) =>
        searchNotes(
          typeof input.query === "string" ? input.query : "",
          optionalLimit(input, 20),
        ),
    },
    {
      id: "notes.update",
      name: "修改笔记",
      description: "",
      parameters: "id:string, content:string",
      permission: "LOCAL_WRITE",
      execute: (input) =>
        updateNote(stringInput(input, "id"), stringInput(input, "content")),
    },
    {
      id: "notes.delete",
      name: "删除笔记",
      description: "",
      parameters: "id:string",
      permission: "LOCAL_WRITE",
      execute: (input) => deleteNote(stringInput(input, "id")),
    },
    {
      id: "tasks.agenda",
      name: "日程总览",
      description: "Pending reminders and todos by due date.",
      parameters: "limit?:number",
      permission: "SAFE_READ",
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
      name: "角色状态",
      description: "Mood, activity, goal and interaction settings.",
      parameters: "",
      permission: "SAFE_READ",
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
      name: "运行诊断",
      description: "Scheduler, model and recent errors.",
      parameters: "",
      permission: "SAFE_READ",
      async execute() {
        const [heartbeat, runtime, catalog] = await Promise.all([
          invoke<HeartbeatDiagnostics>("get_heartbeat_diagnostics"),
          getRuntimeOverview(),
          getProviderCatalog(),
        ]);
        const { provider, model } = activeSelection(catalog);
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
  const label = kind === "reminder" ? "提醒" : "待办";
  return [
    {
      id: `${kind}.create`,
      name: "新建" + label,
      description: "Resolve dueAt with a time tool.",
      parameters:
        kind === "reminder"
          ? "title:string, dueAt:ms"
          : "title:string, dueAt?:ms",
      permission: "LOCAL_WRITE",
      execute: (input) =>
        createTaskItem(
          kind,
          stringInput(input, "title"),
          kind === "reminder" || input.dueAt != null
            ? numberInput(input, "dueAt")
            : undefined,
        ),
    },
    {
      id: `${kind}.list`,
      name: "列出" + label,
      description: "Returns IDs, pending by default.",
      parameters: "includeCompleted?:boolean",
      permission: "SAFE_READ",
      execute: (input) => listTaskItems(kind, input.includeCompleted === true),
    },
    {
      id: `${kind}.complete`,
      name: "完成" + label,
      description: "",
      parameters: "id:string",
      permission: "LOCAL_WRITE",
      execute: (input) => setTaskItemStatus(stringInput(input, "id"), "done"),
    },
    {
      id: `${kind}.cancel`,
      name: "取消" + label,
      description: "Keep history. List first to identify the correct ID.",
      parameters: "id:string",
      permission: "LOCAL_WRITE",
      execute: (input) =>
        setTaskItemStatus(stringInput(input, "id"), "cancelled"),
    },
    {
      id: `${kind}.delete`,
      name: "删除" + label,
      description: "Permanent deletion.",
      parameters: "id:string",
      permission: "LOCAL_WRITE",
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

import { userTextFromEvent } from "./events";
import { invoke } from "@tauri-apps/api/core";
import { consolidateMemories, writeMemory } from "../memory/manager";
import { getRelationshipSummary, retrieveMemories } from "../memory/retrieval";
import { listTaskItems } from "../items/items";
import {
  clearCurrentConversation,
  getRecentWorkingMessages,
  persistWorkingMessage,
} from "../memory/working";
import { getPetState, updatePetState } from "../pet/petState";
import { activeSelection, getProviderCatalog } from "../providers/config";
import { getSoul } from "../soul/soul";
import { getAppSettings, reportHeartbeatStage } from "../settings/settings";
import { createDesktopSkillRegistry } from "../skills/builtins";
import { AgentRuntime, type RuntimeDependencies } from "./runtime";

function memoryContextLine(
  memory: Awaited<ReturnType<typeof retrieveMemories>>[number],
) {
  const metadata = [
    `id=${memory.id}`,
    `source=${memory.sourceType ?? "unknown"}`,
    `confidence=${memory.confidence.toFixed(2)}`,
    `observedAt=${new Date(memory.createdAt).toISOString()}`,
  ];
  if (memory.validFrom)
    metadata.push(`validFrom=${new Date(memory.validFrom).toISOString()}`);
  if (memory.validTo)
    metadata.push(`validTo=${new Date(memory.validTo).toISOString()}`);
  return `[${memory.kind} ${metadata.join(" ")}] ${memory.content}`;
}

/** Bind the platform-independent Agent to Tauri commands and window callbacks. */
export function createDesktopRuntime(
  onMessage: RuntimeDependencies["onMessage"],
  onActionExecuted?: RuntimeDependencies["onActionExecuted"],
) {
  return new AgentRuntime({
    // The native side resolves API credentials or the Codex session for each request.
    provider: { complete: (request) => invoke("complete_llm", { request }) },
    traceEvent: (event) =>
      invoke("trace_event", {
        trace: {
          id: event.id,
          eventType: event.type,
          source: event.source,
          timestamp: event.timestamp,
          payloadJson:
            event.payload === undefined || event.type === "USER_MESSAGE"
              ? undefined
              : JSON.stringify(event.payload),
        },
      }),
    traceAction: (trace) => invoke("trace_action", { trace }),
    loadContextSources: async (event) => {
      const query = userTextFromEvent(event) ?? event.type;
      const [soul, petState, memories, relationshipSummary, catalog] =
        await Promise.all([
          getSoul(),
          getPetState(),
          retrieveMemories(query),
          getRelationshipSummary(),
          getProviderCatalog(),
        ]);
      const { provider, model } = activeSelection(catalog);
      const relevantMemoryIds = memories.map((memory) => memory.id);
      return {
        soul: soul.content,
        soulVersion: soul.soulVersion,
        petState,
        relevantMemories: memories.map(memoryContextLine),
        relevantMemoryIds,
        relationshipSummary,
        runtimeMetadata: {
          activeProviderName: provider?.displayName,
          activeModelDisplayName: model?.displayName,
          activeModelId: model?.modelId,
        },
      };
    },
    loadRecentMessages: getRecentWorkingMessages,
    persistMessage: persistWorkingMessage,
    clearConversation: clearCurrentConversation,
    writeMemory,
    canAutoWander: async () => (await getAppSettings()).autoWander,
    consolidateMemories,
    loadHeartbeatPolicy: async () =>
      Promise.all([
        getAppSettings(),
        getPetState(),
        invoke<number[]>("get_recent_proactive_speech_timestamps"),
        invoke<boolean>("is_chat_bubble_visible"),
      ]).then(
        ([settings, petState, proactiveSpeechTimestamps, bubbleVisible]) => ({
          settings,
          petState,
          proactiveSpeechTimestamps,
          bubbleVisible,
        }),
      ),
    updatePetState,
    onMessage,
    onActionExecuted,
    skillRegistry: createDesktopSkillRegistry(),
    reportHeartbeat: reportHeartbeatStage,
    loadPendingReminders: async () =>
      (await listTaskItems("reminder", false))
        .filter((item) => item.status === "pending")
        .map(({ dueAt }) => ({ dueAt })),
  });
}

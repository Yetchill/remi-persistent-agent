import { vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../settings/settings";
import { AgentRuntime, type RuntimeDependencies } from "../runtime";
import type { ContextSources } from "../context";

export function context(): ContextSources {
  return {
    soul: "Name: Remi",
    runtimeMetadata: {
      activeProviderName: "DeepSeek",
      activeModelDisplayName: "DeepSeek Reasoner",
      activeModelId: "deepseek-reasoner",
    },
    petState: {
      mood: "neutral",
      activity: "idle",
      x: 0,
      y: 0,
      opacity: 1,
    },
  };
}

export function makeRuntime(
  overrides: Partial<RuntimeDependencies> &
    Pick<RuntimeDependencies, "provider">,
) {
  return new AgentRuntime({
    traceEvent: vi.fn().mockResolvedValue(undefined),
    traceAction: vi.fn().mockResolvedValue(undefined),
    loadContextSources: async () => context(),
    loadRecentMessages: async () => [],
    persistMessage: vi.fn().mockResolvedValue(undefined),
    writeMemory: vi.fn().mockResolvedValue(undefined),
    canAutoWander: async () => true,
    updatePetState: vi.fn().mockResolvedValue(undefined),
    onMessage: vi.fn(),
    ...overrides,
  });
}

export function heartbeatPolicy(
  settings: Partial<typeof DEFAULT_SETTINGS> = {},
) {
  return {
    settings: {
      ...DEFAULT_SETTINGS,
      agentHeartbeat: true,
      proactiveInteraction: true,
      ...settings,
    },
    petState: context().petState,
  };
}

/** Return provider messages in order, failing the test on any unexpected request. */
export function scriptedProvider(...outputs: string[]) {
  const complete = vi.fn<RuntimeDependencies["provider"]["complete"]>(
    async () => {
      const content = outputs.shift();
      if (content === undefined) throw new Error("Unexpected model call");
      return { content };
    },
  );
  return { complete };
}

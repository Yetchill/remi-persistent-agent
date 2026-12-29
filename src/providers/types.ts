export type LlmMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type AgentLlmRequest = {
  eventId: string;
  eventType: string;
  messages: LlmMessage[];
  traceMetadata?: {
    provider?: string;
    model?: string;
    soulVersion: number;
    memoryPolicyVersion: string;
    retrievedMemoryIds?: string[];
    injectedMemoryCount?: number;
    agentStep?: number;
  };
};

export type AgentLlmResponse = {
  content: string;
  inputTokens?: number;
  outputTokens?: number;
};

export interface LlmProvider {
  complete(request: AgentLlmRequest): Promise<AgentLlmResponse>;
}

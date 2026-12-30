import { invoke } from "@tauri-apps/api/core";

type RequestSummary = {
  id: string;
  timestamp: number;
  eventType: string;
  model: string;
  provider: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
  success: boolean;
  error?: string;
  hasBody: boolean;
};
export type Log = { logBodies: boolean; entries: RequestSummary[] };

export function requestDetail(id: string) {
  return invoke<[string, string | null]>("request_detail", { id });
}

export const requestLog = () => invoke<Log>("request_log");
export const logBodies = (enabled: boolean) =>
  invoke<void>("set_log_bodies", { enabled });
export const clearRequestLog = () => invoke<void>("clear_request_log");

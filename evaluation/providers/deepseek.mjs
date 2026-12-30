// Explicit opt-in. Only synthetic messages go to this fixed first-party endpoint.
// Neither the API key nor provider reasoning crosses into the evidence writer.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const model = "deepseek-flash";
const endpoint = "https://api.deepseek.com/chat/completions";
const Clock = Date; // The scenario clock must never affect the account ledger.
const root = ".private/agent-evaluation";
const ledger = join(root, "cost.jsonl");

// Peak CNY per million tokens, no discount for caching.
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
const peak = (input, output) => input * 2 + output * 8;
const maxOutput = 8192;
const reserve = peak(1_048_576, maxOutput);

function savedKey() {
  const dir = join(
    homedir(),
    "Library/Application Support/dev.remi.personal-agent",
  );
  const id = execFileSync(
    "sqlite3",
    [
      "-readonly",
      join(dir, "remi.sqlite3"),
      `SELECT p.id FROM providers p
     JOIN provider_models m ON m.provider_id=p.id
     JOIN provider_selection s ON s.active_provider_id=p.id AND s.active_model_id=m.id
     WHERE p.base_url='https://api.deepseek.com' AND p.provider_type='openai-compatible'
       AND p.enabled=1 AND m.enabled=1 AND m.model_id='deepseek-flash'`,
    ],
    { encoding: "utf8" },
  ).trim();
  if (!id) throw Error("No matching active DeepSeek Flash configuration");
  return JSON.parse(
    readFileSync(join(dir, "credentials/providers.json"), "utf8"),
  )[id];
}

function journal(entry) {
  appendFileSync(
    ledger,
    JSON.stringify({ time: new Clock().toISOString(), ...entry }) + "\n",
    { mode: 0o600, flush: true },
  );
}

// Hold the full worst-case request cost before sending. An interruption or
// missing usage leaves the reservation in place, even across independent runs.
function authorize(run, request, limit) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lock = ledger + ".lock";
  mkdirSync(lock);
  try {
    const amounts = new Map();
    if (existsSync(ledger))
      for (const line of readFileSync(ledger, "utf8").trim().split("\n")) {
        const row = JSON.parse(line);
        amounts.set(row.id, row.micro);
      }
    const used = [...amounts.values()].reduce((sum, x) => sum + x, 0);
    if (!(used + reserve <= limit))
      throw Error("Cumulative CNY budget insufficient for next request");
    const id = randomUUID();
    journal({
      id,
      run,
      event: request.eventId,
      step: request.traceMetadata.agentStep,
      micro: reserve,
      state: "reserved",
    });
    return id;
  } finally {
    rmdirSync(lock);
  }
}

export function deepseek(opts, run) {
  const limit = Math.floor(Number(opts.budget) * 1e6);
  if (!(limit > 0 && limit <= 20e6)) throw Error("Invalid live budget");
  const key = opts["from-remi"] ? savedKey() : process.env.DEEPSEEK_API_KEY;
  if (!key || !/^[A-Za-z0-9._-]+$/.test(key))
    throw Error("DeepSeek key missing or invalid");
  return {
    name: "DeepSeek",
    model,
    displayName: "DeepSeek-V4.1-Flash",
    maxTokens: maxOutput,
    async complete(request) {
      const id = authorize(run, request, limit);
      const body = JSON.stringify({
        model,
        messages: request.messages,
        max_tokens: maxOutput,
      });
      const res = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body,
        signal: AbortSignal.timeout(120000),
      });
      if (!res.ok) throw Error("DeepSeek HTTP " + res.status);
      const data = await res.json();
      const u = data.usage;
      if (
        [u?.prompt_tokens, u?.completion_tokens].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        )
      ) {
        const micro = peak(u.prompt_tokens, u.completion_tokens);
        journal({
          id,
          run,
          state: "settled",
          micro,
          input: u.prompt_tokens,
          output: u.completion_tokens,
          hit: u.prompt_cache_hit_tokens,
        });
        if (micro > reserve) throw Error("Unexpected token accounting");
      }
      const choice = data.choices?.[0];
      if (typeof choice?.message?.content !== "string")
        throw Error("No text response");
      return {
        receipt: id,
        serverModel: data.model,
        finish: choice.finish_reason,
        usage: u
          ? {
              prompt_tokens: u.prompt_tokens,
              completion_tokens: u.completion_tokens,
              cache_hit: u.prompt_cache_hit_tokens,
              cache_miss: u.prompt_cache_miss_tokens,
            }
          : null,
        content: choice.message.content,
      };
    },
  };
}

import { invoke } from "@tauri-apps/api/core";
import { expect, it, vi } from "vitest";
import { getRecentMessages } from "./history";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("filters internal assistant output without hiding quoted user text", async () => {
  const user = { role: "user", content: '<skill_call id="notes.create"/>' };
  const reply = { role: "assistant", content: "已记录。" };
  vi.mocked(invoke).mockResolvedValueOnce([
    user,
    { role: "assistant", content: user.content },
    { role: "assistant", content: "[SKILL OBSERVATION]" },
    { role: "assistant", content: "<｜｜DSML｜｜ calls>" },
    reply,
  ]);
  expect(await getRecentMessages()).toEqual([user, reply]);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("get_recent_messages", {
    limit: 12,
  });
});

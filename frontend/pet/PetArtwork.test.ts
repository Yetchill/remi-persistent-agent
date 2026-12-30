import { describe, expect, it, vi } from "vitest";
import { StateFramePreloader } from "./PetArtwork";

describe("state-scoped frame preloading", () => {
  it("deduplicates a state family and never preloads unrelated states", async () => {
    const decode = vi.fn().mockResolvedValue(true);
    const preloader = new StateFramePreloader(2, decode);

    const first = preloader.preload("idle", ["idle-1", "idle-2", "idle-1"]);
    const duplicate = preloader.preload("idle", ["idle-1", "idle-2"]);
    expect(first).toBe(duplicate);
    await first;
    expect(decode.mock.calls.map(([source]) => source)).toEqual([
      "idle-1",
      "idle-2",
    ]);
    expect(decode).not.toHaveBeenCalledWith("walk-1");
  });

  it("keeps only a small LRU of ready state metadata", async () => {
    const preloader = new StateFramePreloader(2, async () => true);
    await preloader.preload("idle", ["idle"]);
    await preloader.preload("walk", ["walk"]);
    await preloader.preload("talk", ["talk"]);
    expect(preloader.readyFamilyKeys()).toEqual(["walk", "talk"]);
    expect(preloader.has("idle")).toBe(false);
  });

  it("does not mark a family ready when decode fails", async () => {
    const preloader = new StateFramePreloader(
      2,
      async (source) => source !== "bad",
    );
    await expect(preloader.preload("talk", ["good", "bad"])).resolves.toBe(
      false,
    );
    expect(preloader.has("talk")).toBe(false);
  });
});

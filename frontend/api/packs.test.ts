import { describe, expect, it, vi } from "vitest";
import {
  frameFilesForState,
  releasePetPack,
  resolvePetPack,
  type PetPack,
} from "./packs";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const minimalPack: PetPack = {
  id: "minimal",
  name: "Minimal",
  version: "1.0",
  defaultState: "idle",
  states: { idle: ["idle.png"] },
  suggestedLoops: {},
  source: "imported",
  rootPath: "/tmp/minimal",
};

describe("Pet Pack state fallback", () => {
  it("uses idle when an optional visual state is absent", () => {
    expect(frameFilesForState(minimalPack, "talk")).toEqual(["idle.png"]);
    expect(frameFilesForState(minimalPack, "walk")).toEqual(["idle.png"]);
    expect(frameFilesForState(minimalPack, "think")).toEqual(["idle.png"]);
    expect(frameFilesForState(minimalPack, "sleep")).toEqual(["idle.png"]);
  });

  it("prefers a suggested animation loop when present", () => {
    expect(
      frameFilesForState(
        {
          ...minimalPack,
          suggestedLoops: { idle: ["idle.png", "idle.png"] },
        },
        "idle",
      ),
    ).toHaveLength(2);
  });

  it("uses suggested loops for any animated state", () => {
    expect(
      frameFilesForState(
        {
          ...minimalPack,
          states: { idle: ["idle.png"], think: ["think.png"] },
          suggestedLoops: {
            think: ["think.png", "think-2.png", "think.png"],
          },
        },
        "think",
      ),
    ).toHaveLength(3);
  });

  it("keeps imported PNG packs on the scoped byte-to-blob path", async () => {
    invokeMock.mockResolvedValue([137, 80, 78, 71]);
    const createObjectUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValueOnce("blob:idle")
      .mockReturnValueOnce("blob:talk");
    const revokeObjectUrl = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    const pack: PetPack = {
      ...minimalPack,
      states: { idle: ["idle.png"], talk: ["talk.png"] },
    };

    const resolved = await resolvePetPack(pack);
    expect(resolved.states).toEqual({
      idle: ["blob:idle"],
      talk: ["blob:talk"],
    });
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(createObjectUrl).toHaveBeenCalledTimes(2);
    releasePetPack(resolved);
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:idle");
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:talk");
    createObjectUrl.mockRestore();
    revokeObjectUrl.mockRestore();
    invokeMock.mockReset();
  });
});

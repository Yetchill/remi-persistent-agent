import { describe, expect, it } from "vitest";
import {
  createRuntimeAssetCatalog,
  runtimeDensityForDpr,
  type RuntimeAssetManifest,
} from "./assets";

const variant = (path: string) => ({
  path,
  sha256: "hash",
  width: 1,
  height: 1,
  compressedBytes: 1,
  estimatedDecodedBytes: 4,
});

const manifest: RuntimeAssetManifest = {
  schemaVersion: 1,
  pack: {
    id: "test",
    name: "Test",
    displayName: "Test",
    version: "1",
    defaultState: "idle",
  },
  stateMapping: {
    states: {
      idle: ["masters/idle.png"],
      talk: ["masters/missing.png"],
    },
    suggestedLoops: { talk: ["masters/missing.png"] },
  },
  frames: {
    "masters/idle.png": {
      canonicalMasterPath: "masters/idle.png",
      sourcePath: "masters/idle.png",
      sourceMode: "manifest_master",
      masterSha256: "master",
      variants: {
        "1x": variant("runtime/1x/idle.webp"),
        "2x": variant("runtime/2x/idle.webp"),
      },
    },
    "masters/missing.png": {
      canonicalMasterPath: "masters/missing.png",
      sourcePath: "masters/missing.png",
      sourceMode: "manifest_master",
      masterSha256: "missing",
      variants: {
        "1x": variant("runtime/1x/missing.webp"),
        "2x": variant("runtime/2x/missing.webp"),
      },
    },
  },
};

describe("built-in runtime asset loader", () => {
  it("selects 1x for standard displays and 2x for Retina", () => {
    expect(runtimeDensityForDpr(1)).toBe("1x");
    expect(runtimeDensityForDpr(1.49)).toBe("1x");
    expect(runtimeDensityForDpr(1.5)).toBe("2x");
    expect(runtimeDensityForDpr(2)).toBe("2x");

    const one = createRuntimeAssetCatalog(
      manifest,
      { "runtime/1x/idle.webp": "idle@1x" },
      1,
    );
    const two = createRuntimeAssetCatalog(
      manifest,
      { "runtime/2x/idle.webp": "idle@2x" },
      2,
    );
    expect(one.character.states.idle).toEqual(["idle@1x"]);
    expect(two.character.states.idle).toEqual(["idle@2x"]);
  });

  it("falls back to idle for missing runtime files and missing states", () => {
    const catalog = createRuntimeAssetCatalog(
      manifest,
      { "runtime/2x/idle.webp": "idle@2x" },
      2,
    );
    expect(catalog.character.states.talk).toEqual(["idle@2x"]);
    expect(catalog.character.states.walk).toEqual(["idle@2x"]);
    expect(catalog.character.states.sleep).toEqual(["idle@2x"]);
    expect(catalog.character.loops.talk).toEqual(["idle@2x"]);
    expect(catalog.assetByFilename["masters/missing.png"]).toBe("idle@2x");
  });
});

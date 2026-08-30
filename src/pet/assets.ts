import runtimeManifestJson from "../assets/pets/remi_hanfu/runtime/runtime-manifest.json";
import type { PetVisualState } from "./animation";

export type RuntimeDensity = "1x" | "2x";

type RuntimeVariant = {
  path: string;
  sha256: string;
  width: number;
  height: number;
  compressedBytes: number;
  estimatedDecodedBytes: number;
};

type RuntimeFrame = {
  canonicalMasterPath: string;
  sourcePath: string;
  sourceMode: string;
  masterSha256: string;
  variants: Record<RuntimeDensity, RuntimeVariant>;
};

export type RuntimeAssetManifest = {
  schemaVersion: number;
  pack: {
    id: string;
    name: string;
    displayName: string;
    version: string;
    defaultState: string;
  };
  stateMapping: {
    states: Record<string, string[]>;
    suggestedLoops: Record<string, string[]>;
  };
  frames: Record<string, RuntimeFrame>;
};

export function runtimeDensityForDpr(dpr: number): RuntimeDensity {
  return Number.isFinite(dpr) && dpr >= 1.5 ? "2x" : "1x";
}

export function createRuntimeAssetCatalog(
  manifest: RuntimeAssetManifest,
  urlByRuntimePath: Readonly<Record<string, string>>,
  dpr: number,
) {
  const density = runtimeDensityForDpr(dpr);
  const defaultState = manifest.pack.defaultState || "idle";
  const defaultFrameIds = manifest.stateMapping.states[defaultState] ?? [];
  const resolveDirect = (frameId: string) => {
    const variant = manifest.frames[frameId]?.variants[density];
    return variant ? urlByRuntimePath[variant.path] : undefined;
  };
  const firstValidDefault = defaultFrameIds
    .map(resolveDirect)
    .find((url): url is string => Boolean(url));
  if (!firstValidDefault) {
    throw new Error(
      `Runtime pet assets have no usable ${defaultState} fallback for ${density}`,
    );
  }
  const resolveFrame = (frameId: string) =>
    resolveDirect(frameId) ?? firstValidDefault;
  const resolveMap = (mapping: Record<string, string[]>) =>
    Object.fromEntries(
      Object.entries(mapping).map(([state, frameIds]) => {
        const resolved = frameIds
          .map(resolveDirect)
          .filter(Boolean) as string[];
        return [state, resolved.length ? resolved : [firstValidDefault]];
      }),
    );
  const states = resolveMap(manifest.stateMapping.states);
  if (!states.idle?.length) states.idle = [firstValidDefault];
  const suggestedLoops = Object.fromEntries(
    Object.entries(manifest.stateMapping.suggestedLoops).map(
      ([state, frameIds]) => {
        const resolved = frameIds
          .map(resolveDirect)
          .filter(Boolean) as string[];
        return [
          state,
          resolved.length ? resolved : (states[state] ?? states.idle),
        ];
      },
    ),
  );
  const idleFallback = suggestedLoops.idle?.length
    ? suggestedLoops.idle
    : states.idle;
  const statesWithIdleFallback = new Proxy(states, {
    get(target, property: string | symbol) {
      if (typeof property !== "string") return Reflect.get(target, property);
      return target[property]?.length ? target[property] : idleFallback;
    },
  });
  return {
    density,
    assetByFilename: Object.fromEntries(
      Object.keys(manifest.frames).map((frameId) => [
        frameId,
        resolveFrame(frameId),
      ]),
    ) as Readonly<Record<string, string>>,
    character: {
      name: manifest.pack.name,
      displayName: manifest.pack.displayName,
      defaultState: defaultState as PetVisualState,
      states: statesWithIdleFallback as unknown as Record<
        PetVisualState,
        readonly string[]
      >,
      loops: suggestedLoops as Partial<
        Record<PetVisualState, readonly string[]>
      >,
    },
  };
}

const runtimeAssetModules = import.meta.glob(
  "../assets/pets/remi_hanfu/runtime/**/*.webp",
  { eager: true, query: "?url", import: "default" },
) as Record<string, string>;

const runtimeUrlByPath = Object.fromEntries(
  Object.entries(runtimeAssetModules).map(([modulePath, url]) => {
    const marker = "/remi_hanfu/";
    const markerIndex = modulePath.lastIndexOf(marker);
    return [
      markerIndex >= 0
        ? modulePath.slice(markerIndex + marker.length)
        : modulePath,
      url,
    ];
  }),
);

const runtimeCatalog = createRuntimeAssetCatalog(
  runtimeManifestJson as RuntimeAssetManifest,
  runtimeUrlByPath,
  typeof window === "undefined" ? 1 : window.devicePixelRatio,
);

export const REMI_HANFU_RUNTIME_DENSITY = runtimeCatalog.density;
export const REMI_HANFU_ASSET_BY_FILENAME = runtimeCatalog.assetByFilename;
export const REMI_HANFU_CHARACTER = runtimeCatalog.character;

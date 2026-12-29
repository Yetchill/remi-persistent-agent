import manifest from "../assets/pets/remi_hanfu/manifest.json";

export type PetVisualState = keyof typeof manifest.timelines;
export const BUILTIN_PET_PACK_ID = manifest.id;

const urls = import.meta.glob("../assets/pets/remi_hanfu/runtime/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

const rows = new Map(
  Object.entries(urls).map(([path, url]) => [
    path.split("/").at(-1)!.replace(".webp", ""),
    url,
  ]),
);
const idle = rows.get("idle");
if (!idle) throw new Error("Missing Remi idle strip");

export const builtinPack = {
  id: manifest.id,
  name: manifest.name,
  version: manifest.version,
  defaultState: manifest.defaultState,
  source: "builtin" as const,
  rootPath: null,
  states: manifest.states,
  suggestedLoops: {},
};

export function stripFor(state: PetVisualState) {
  const key = rows.has(state) ? state : "idle";
  return { source: rows.get(key)!, timeline: manifest.timelines[key] };
}

/** One viewport per exposure. An index may repeat with a different hold. */
export function stripAnimation(timeline: number[][]) {
  const duration = timeline.reduce((sum, [, ms]) => sum + ms, 0);
  const last = Math.max(...timeline.map(([index]) => index), 1);
  let elapsed = 0;
  const keyframes = timeline.map(([index, ms]) => {
    const offset = elapsed / duration;
    elapsed += ms;
    return {
      objectPosition: `${(index * 100) / last}% 50%`,
      offset,
      easing: "step-end",
    };
  });
  // The last exposure needs an explicit end or WebKit interpolates to its underlying style.
  keyframes.push({ ...keyframes.at(-1)!, offset: 1 });
  return { keyframes, duration };
}

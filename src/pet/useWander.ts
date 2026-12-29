import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { AppSettings } from "../settings/settings";
import { runWanderLoop, type WalkPlayback } from "./motion";
import { updatePetState } from "./petState";
import type { PosePlayer } from "./playback";
import type { PetPosition, WorkArea } from "./screen";

/** Only the native drag or the wander loop may own the window position at any time. */
export function useWander(
  player: PosePlayer,
  settings: AppSettings,
  available: boolean,
) {
  const [walk, setWalk] = useState<WalkPlayback>();
  const controller = useRef<AbortController | null>(null);
  const [dragging, setDragging] = useState(false);
  const enabled = available && settings.autoWander && !dragging;
  const { movementSpeed, wanderIntervalSeconds, petSize } = settings;

  useEffect(() => {
    if (!enabled) return;
    const owner = new AbortController();
    controller.current = owner;
    const signal = owner.signal;
    async function start() {
      const [workArea, initialPosition] = await Promise.all([
        invoke<WorkArea>("get_work_area"),
        invoke<PetPosition>("get_pet_position"),
      ]);
      if (signal.aborted) return;
      await runWanderLoop({
        workArea,
        initialPosition,
        signal,
        wanderDelayMs: wanderIntervalSeconds * 1000,
        speed: movementSpeed,
        canMove: async () => !signal.aborted && player.pose === "idle",
        onPose: (pose) => {
          // Commit the exposure before dispatching its matching native footfall.
          if (!signal.aborted) flushSync(() => setWalk(pose));
        },
        move: async (target) => {
          if (!signal.aborted) await invoke("set_pet_position", target);
        },
        onMoveStart: async (move) => {
          if (signal.aborted) return;
          setWalk(move);
          player.move(true);
          await updatePetState({ activity: "wandering" });
        },
        onMoveFinished: async (target) => {
          if (signal.aborted) return;
          player.move(false);
          setWalk(undefined);
          await updatePetState({ ...target, activity: "idle" });
        },
        onMoveCancelled: async (target) => {
          // A native drag persists its own final position, even if the old invoke completes late.
          if (signal.reason !== "drag" && controller.current === owner)
            await updatePetState(target);
        },
      });
    }
    void start().catch((error) => console.error("Wander failed", error));
    return () => {
      owner.abort();
      setWalk(undefined);
      if (player.pose === "walk") {
        player.move(false);
        void updatePetState({ activity: "idle" });
      }
    };
  }, [enabled, player, movementSpeed, wanderIntervalSeconds, petSize]);

  function drag(value: boolean) {
    if (value) {
      controller.current?.abort("drag");
      if (player.pose === "walk")
        void updatePetState({ activity: "idle" }).catch(console.error);
    }
    player.drag(value);
    setDragging(value);
  }
  return { walk, dragging, drag };
}

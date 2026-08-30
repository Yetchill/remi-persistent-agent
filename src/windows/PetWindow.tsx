import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentAction } from "../agent/actions";
import type { ConversationMessage } from "../agent/context";
import type { AgentEvent } from "../agent/events";
import { AgentRuntime } from "../agent/runtime";
import {
  estimateSpeechBubbleDuration,
  type BubblePlacement,
} from "../chat/bubbleState";
import {
  estimateTalkDuration,
  resolveVisualState,
  type PetVisualState,
  visualStateForActivity,
} from "../pet/animation";
import { runWanderLoop, type MotionDirection } from "../pet/motion";
import {
  advanceIdleBehavior,
  applyPoseIntent,
  createPoseDirectorState,
  expirePoseDirectorState,
  nextPoseWakeAt,
  resolveDirectedPose,
  resumePendingInteractionEmote,
  wakePoseDirector,
  type PoseDirectorState,
} from "../pet/poseDirector";
import { showPetContextMenu } from "../pet/contextMenu";
import {
  listPetPacks,
  onPetPackChanged,
  releasePetPack,
  resolvePetPack,
  type PetPack,
  type ResolvedPetPack,
} from "../pet/packs";
import {
  recoverActivity,
  updatePetState,
  type PetState,
} from "../pet/petState";
import { PetView } from "../pet/PetView";
import type { PetPosition, WorkArea } from "../pet/screen";
import { clearCurrentConversation } from "../memory/working";
import {
  DEFAULT_SETTINGS,
  getAppSettings,
  movementDuration,
  type AppSettings,
  reportHeartbeatStage,
  updateAppSettings,
} from "../settings/settings";
import {
  AGENT_HEARTBEAT_FINISHED,
  BUBBLE_AGENT_MESSAGE,
  BUBBLE_CONVERSATION_CLEARED,
  BUBBLE_PLACEMENT_CHANGED,
  BUBBLE_REQUEST_FINISHED,
  BUBBLE_USER_MESSAGE,
  PET_STATE_CHANGED,
  PROFILE_IMPORTED,
  RUN_AGENT_HEARTBEAT,
  SETTINGS_CHANGED,
  type BubbleRequestResult,
  type HeartbeatTriggerEvent,
} from "./events";

const DRAG_WANDER_COOLDOWN_MS = 15_000;
const DEFAULT_PET_STATE: PetState = {
  energy: 100,
  boredom: 0,
  mood: "neutral",
  activity: "idle",
  x: 0,
  y: 0,
  opacity: 1,
};

export function PetWindow() {
  const [ready, setReady] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [wanderCooldownUntil, setWanderCooldownUntil] = useState(0);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [petState, setPetState] = useState<PetState>(DEFAULT_PET_STATE);
  const [visualState, setVisualState] = useState<PetVisualState>("idle");
  const [movementDirection, setMovementDirection] =
    useState<MotionDirection>("none");
  const [petPack, setPetPack] = useState<ResolvedPetPack>();
  const runtimeRef = useRef<AgentRuntime | null>(null);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const petStateRef = useRef<PetState>(DEFAULT_PET_STATE);
  const visualStateRef = useRef<PetVisualState>("idle");
  const visualTimerRef = useRef<number | undefined>(undefined);
  const talkFinishedRef = useRef<Promise<void> | undefined>(undefined);
  const resolveTalkRef = useRef<(() => void) | undefined>(undefined);
  const petPackRef = useRef<ResolvedPetPack | undefined>(undefined);
  const petPackRequestRef = useRef(0);
  const petPackMountedRef = useRef(true);
  const heartbeatInFlightRef = useRef<Promise<void> | null>(null);
  const wanderGenerationRef = useRef(0);
  const latestMotionPositionRef = useRef<PetPosition | null>(null);
  const poseDirectorRef = useRef<PoseDirectorState | null>(null);
  const interactionPoseRef = useRef<"talk" | "think" | null>(null);
  const [poseDirectorRevision, setPoseDirectorRevision] = useState(0);
  poseDirectorRef.current ??= createPoseDirectorState();

  const applyPetPack = useCallback(async (pack: PetPack) => {
    const request = ++petPackRequestRef.current;
    const resolved = await resolvePetPack(pack);
    if (!petPackMountedRef.current || request !== petPackRequestRef.current) {
      releasePetPack(resolved);
      return;
    }
    const previous = petPackRef.current;
    petPackRef.current = resolved;
    setPetPack(resolved);
    if (previous) releasePetPack(previous);
  }, []);

  const applyPetState = useCallback((next: PetState) => {
    petStateRef.current = next;
    setPetState(next);
  }, []);

  const runAgentHeartbeat = useCallback((trigger: HeartbeatTriggerEvent) => {
    if (heartbeatInFlightRef.current) return heartbeatInFlightRef.current;
    const run = (async () => {
      try {
        await runtimeRef.current?.recordAgentHeartbeat(trigger);
      } finally {
        heartbeatInFlightRef.current = null;
      }
    })();
    heartbeatInFlightRef.current = run;
    return run;
  }, []);

  const applyVisualState = useCallback((next: PetVisualState) => {
    visualStateRef.current = next;
    setVisualState(next);
  }, []);

  const refreshDirectedPose = useCallback(
    (interactionPose = interactionPoseRef.current) => {
      const now = Date.now();
      const director = expirePoseDirectorState(poseDirectorRef.current!, now);
      poseDirectorRef.current = director;
      const activity = petStateRef.current.activity;
      applyVisualState(
        resolveDirectedPose(
          director,
          {
            sleeping: activity === "sleeping",
            talking: interactionPose === "talk",
            thinking: interactionPose === "think",
            walking: activity === "wandering",
            interactionOverrideScene: interactionPose !== null,
          },
          now,
        ),
      );
    },
    [applyVisualState],
  );

  const directUserPose = useCallback((text: string) => {
    const applied = applyPoseIntent(poseDirectorRef.current!, text);
    poseDirectorRef.current = applied.state;
    setPoseDirectorRevision((revision) => revision + 1);
    return applied;
  }, []);

  const resumeUserEmote = useCallback(() => {
    const current = poseDirectorRef.current!;
    const next = resumePendingInteractionEmote(current);
    if (next === current) return;
    poseDirectorRef.current = next;
    setPoseDirectorRevision((revision) => revision + 1);
  }, []);

  const stopTimedVisual = useCallback(() => {
    if (visualTimerRef.current !== undefined) {
      window.clearTimeout(visualTimerRef.current);
      visualTimerRef.current = undefined;
    }
    resolveTalkRef.current?.();
    resolveTalkRef.current = undefined;
    interactionPoseRef.current = null;
  }, []);

  const startTalkVisual = useCallback(
    (text: string) => {
      stopTimedVisual();
      interactionPoseRef.current = "talk";
      refreshDirectedPose("talk");
      talkFinishedRef.current = new Promise<void>((resolve) => {
        resolveTalkRef.current = resolve;
      });
      visualTimerRef.current = window.setTimeout(() => {
        visualTimerRef.current = undefined;
        if (visualStateRef.current === "talk") {
          interactionPoseRef.current = null;
          resumeUserEmote();
          refreshDirectedPose(null);
          void updatePetState({ activity: "idle" }).then(applyPetState);
        }
        resolveTalkRef.current?.();
        resolveTalkRef.current = undefined;
      }, estimateTalkDuration(text));
    },
    [applyPetState, refreshDirectedPose, resumeUserEmote, stopTimedVisual],
  );

  const receiveMessage = useCallback((message: ConversationMessage) => {
    void emitTo("chat-bubble-window", BUBBLE_AGENT_MESSAGE, message);
  }, []);

  const receiveExecutedAction = useCallback(
    async (event: AgentEvent, action: AgentAction) => {
      if (action.type === "speak") {
        if (visualStateRef.current !== "sleep") startTalkVisual(action.text);
        if (event.type === "AGENT_HEARTBEAT" || event.type === "USER_MESSAGE") {
          const placement = await invoke<BubblePlacement | null>(
            "open_speech_bubble",
            {
              text: action.text,
              durationMs: estimateSpeechBubbleDuration(action.text),
              source:
                event.type === "AGENT_HEARTBEAT"
                  ? "proactive"
                  : "user_conversation",
            },
          );
          if (event.type === "AGENT_HEARTBEAT") {
            if (placement !== null) {
              await reportHeartbeatStage({ stage: "bubble_emitted" });
            } else {
              await reportHeartbeatStage({
                stage: "bubble_suppressed",
                reason: "visible_bubble_has_priority",
              });
            }
            console.debug(
              `[heartbeat] frontend_event=proactive_speak displayed=${placement !== null} placement=${placement ?? "visible_bubble_priority"}`,
            );
          }
        }
        return;
      }
      if (action.type === "sleep") {
        stopTimedVisual();
        poseDirectorRef.current = {
          ...poseDirectorRef.current!,
          sleepRequested: true,
        };
        applyPetState({
          ...petStateRef.current,
          activity: "sleeping",
          mood: "sleepy",
        });
        refreshDirectedPose(null);
        return;
      }
      if (action.type === "wake") {
        stopTimedVisual();
        poseDirectorRef.current = wakePoseDirector(poseDirectorRef.current!);
        applyPetState({
          ...petStateRef.current,
          activity: "idle",
          mood: "neutral",
        });
        refreshDirectedPose(null);
        return;
      }
      if (action.type === "set_activity") {
        const resolved = resolveVisualState([
          visualStateRef.current,
          visualStateForActivity(action.activity),
        ]);
        if (resolved === visualStateRef.current) return;
        stopTimedVisual();
        applyVisualState(resolved);
        applyPetState({ ...petStateRef.current, activity: action.activity });
      }
    },
    [
      applyPetState,
      applyVisualState,
      refreshDirectedPose,
      startTalkVisual,
      stopTimedVisual,
    ],
  );

  if (!runtimeRef.current) {
    runtimeRef.current = AgentRuntime.createDesktopRuntime(
      receiveMessage,
      receiveExecutedAction,
    );
  }

  useEffect(() => {
    void Promise.all([
      getAppSettings(),
      invoke<PetState>("get_pet_state"),
      listPetPacks(),
    ])
      .then(([savedSettings, savedState, catalog]) => {
        setSettings(savedSettings);
        settingsRef.current = savedSettings;
        applyPetState(savedState);
        applyVisualState(visualStateForActivity(savedState.activity));
        const activePack = catalog.packs.find(
          (pack) => pack.id === catalog.activePetPackId,
        );
        if (activePack) void applyPetPack(activePack);
        setInitialized(true);
        return runtimeRef.current?.recordAppStarted();
      })
      .catch((error: unknown) => {
        console.error("Failed to initialize Remi", error);
        setReady(true);
      });

    const unlisteners: Array<() => void> = [];
    let disposed = false;
    const track = (promise: Promise<() => void>) =>
      void promise.then((unlisten) =>
        disposed ? unlisten() : unlisteners.push(unlisten),
      );
    track(
      listen<string>(BUBBLE_USER_MESSAGE, async (event) => {
        let result: BubbleRequestResult = { ok: true };
        const appliedIntent = directUserPose(event.payload);
        const requestedSleep = appliedIntent.intent === "sleep";
        stopTimedVisual();
        talkFinishedRef.current = undefined;
        interactionPoseRef.current = requestedSleep ? null : "think";
        refreshDirectedPose(interactionPoseRef.current);
        try {
          if (petStateRef.current.activity === "sleeping" && !requestedSleep) {
            poseDirectorRef.current = wakePoseDirector(
              poseDirectorRef.current!,
            );
            applyPetState(
              await updatePetState({ activity: "idle", mood: "neutral" }),
            );
            refreshDirectedPose(interactionPoseRef.current);
          }
          await runtimeRef.current?.handleUserMessage(event.payload);
          await talkFinishedRef.current;
        } catch (error) {
          result = {
            ok: false,
            error: "唔……刚刚没连上。请稍后再试。",
          };
          console.error("Agent response failed", error);
        }
        interactionPoseRef.current = null;
        if (!requestedSleep) resumeUserEmote();
        if (requestedSleep) {
          applyPetState(
            await updatePetState({ activity: "sleeping", mood: "sleepy" }),
          );
        }
        refreshDirectedPose(null);
        await emitTo("chat-bubble-window", BUBBLE_REQUEST_FINISHED, result);
      }),
    );
    track(
      listen<AppSettings>(SETTINGS_CHANGED, (event) => {
        settingsRef.current = event.payload;
        setSettings(event.payload);
      }),
    );
    track(
      listen<PetState>(PET_STATE_CHANGED, (event) => {
        applyPetState(event.payload);
        refreshDirectedPose(interactionPoseRef.current);
      }),
    );
    track(
      listen<HeartbeatTriggerEvent>(RUN_AGENT_HEARTBEAT, async (event) => {
        try {
          await runAgentHeartbeat(event.payload);
        } catch (error) {
          console.error("Manual Agent heartbeat failed", error);
        } finally {
          await emitTo("settings-window", AGENT_HEARTBEAT_FINISHED);
        }
      }),
    );
    track(
      onPetPackChanged((pack) => {
        void applyPetPack(pack).catch((error: unknown) =>
          console.error("Failed to switch Pet Pack", error),
        );
      }),
    );
    track(
      listen(PROFILE_IMPORTED, async () => {
        try {
          const [savedSettings, catalog] = await Promise.all([
            getAppSettings(),
            listPetPacks(),
          ]);
          settingsRef.current = savedSettings;
          setSettings(savedSettings);
          await emitTo("chat-bubble-window", SETTINGS_CHANGED, savedSettings);
          const activePack = catalog.packs.find(
            (pack) => pack.id === catalog.activePetPackId,
          );
          if (activePack) await applyPetPack(activePack);
        } catch (error) {
          console.error("Failed to apply imported profile", error);
        }
      }),
    );
    track(
      getCurrentWindow().onMoved(() => {
        void syncBubblePlacement();
      }),
    );
    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [
    applyPetPack,
    applyPetState,
    applyVisualState,
    directUserPose,
    refreshDirectedPose,
    resumeUserEmote,
    runAgentHeartbeat,
    stopTimedVisual,
  ]);

  useEffect(() => {
    petPackMountedRef.current = true;
    return () => {
      petPackMountedRef.current = false;
      petPackRequestRef.current += 1;
      if (petPackRef.current) releasePetPack(petPackRef.current);
      petPackRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    const onClosing = () => {
      void runtimeRef.current?.recordAppClosing();
    };
    window.addEventListener("beforeunload", onClosing);
    return () => window.removeEventListener("beforeunload", onClosing);
  }, []);

  useEffect(
    () => () => {
      stopTimedVisual();
    },
    [stopTimedVisual],
  );

  useEffect(() => {
    if (wanderCooldownUntil <= Date.now()) return;
    const timeout = window.setTimeout(
      () => setWanderCooldownUntil(0),
      wanderCooldownUntil - Date.now(),
    );
    return () => window.clearTimeout(timeout);
  }, [wanderCooldownUntil]);

  useEffect(() => {
    if (!initialized) return;
    const bodyTimer = window.setInterval(() => {
      void runtimeRef.current
        ?.recordBodyHeartbeat()
        .catch((error: unknown) =>
          console.error("Body heartbeat trace failed", error),
        );
    }, 30_000);
    return () => window.clearInterval(bodyTimer);
  }, [initialized]);

  useEffect(() => {
    if (!initialized || !ready) return;
    const now = Date.now();
    const wakeAt = nextPoseWakeAt(poseDirectorRef.current!);
    const delay = Math.max(0, Math.min(120_000, wakeAt - now));
    const timer = window.setTimeout(() => {
      const activity = petStateRef.current.activity;
      poseDirectorRef.current = advanceIdleBehavior(
        poseDirectorRef.current!,
        {
          sleeping: activity === "sleeping",
          talking: interactionPoseRef.current === "talk",
          thinking: interactionPoseRef.current === "think",
          walking: activity === "wandering",
          dragging,
        },
        Date.now(),
      );
      setPoseDirectorRevision((revision) => revision + 1);
      refreshDirectedPose();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [
    dragging,
    initialized,
    poseDirectorRevision,
    ready,
    refreshDirectedPose,
    visualState,
  ]);

  useEffect(() => {
    if (!initialized || ready) return;
    let cancelled = false;
    async function prepareVisiblePet() {
      await invoke("set_pet_window_size", { petSizeName: settings.petSize });
      const current = petStateRef.current;
      const position = await invoke<PetPosition>("set_pet_position", {
        x: latestMotionPositionRef.current?.x ?? current.x,
        y: latestMotionPositionRef.current?.y ?? current.y,
      });
      const restored = await updatePetState({
        ...position,
        activity: recoverActivity(current.activity),
      });
      if (cancelled) return;
      latestMotionPositionRef.current = null;
      applyPetState(restored);
      applyVisualState(visualStateForActivity(restored.activity));
      setReady(true);
    }
    void prepareVisiblePet().catch((error: unknown) => {
      console.error("Failed to prepare the visible pet window", error);
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [applyPetState, applyVisualState, initialized, ready, settings.petSize]);

  useEffect(() => {
    const motionPaused = !["idle", "walk"].includes(visualState);
    if (
      !initialized ||
      !ready ||
      dragging ||
      motionPaused ||
      wanderCooldownUntil > Date.now()
    ) {
      return;
    }
    const abortController = new AbortController();
    const generation = ++wanderGenerationRef.current;
    const isCurrent = () =>
      !abortController.signal.aborted &&
      wanderGenerationRef.current === generation;
    async function startMotion() {
      await invoke("set_pet_window_size", { petSizeName: settings.petSize });
      if (!isCurrent()) return;
      const workArea = await invoke<WorkArea>("get_work_area");
      if (!isCurrent()) return;
      const position = await invoke<PetPosition>("set_pet_position", {
        x: latestMotionPositionRef.current?.x ?? petState.x,
        y: latestMotionPositionRef.current?.y ?? petState.y,
      });
      if (!isCurrent()) return;
      const activity = recoverActivity(petState.activity);
      const restored = await updatePetState({ ...position, activity });
      if (!isCurrent()) return;
      applyPetState(restored);
      setReady(true);
      if (!settings.autoWander || activity === "sleeping") return;
      await runWanderLoop({
        workArea,
        initialPosition: position,
        move: (target) => {
          if (!isCurrent()) return Promise.resolve(undefined);
          latestMotionPositionRef.current = target;
          return invoke("set_pet_position", target);
        },
        onMoveStart: async (move) => {
          if (!isCurrent()) return;
          setMovementDirection(move.direction);
          applyVisualState("walk");
          applyPetState(await updatePetState({ activity: "wandering" }));
        },
        onMoveFinished: async (target) => {
          if (!isCurrent()) return;
          applyPetState(await updatePetState({ ...target, activity: "idle" }));
          latestMotionPositionRef.current = null;
          applyVisualState("idle");
          setMovementDirection("none");
          await syncBubblePlacement();
        },
        onMoveCancelled: async (target) => {
          if (wanderGenerationRef.current !== generation) return;
          const next = await updatePetState(target);
          if (wanderGenerationRef.current !== generation) return;
          latestMotionPositionRef.current = null;
          applyPetState(next);
          setMovementDirection("none");
        },
        wanderDelayMs: settings.wanderIntervalSeconds * 1_000,
        moveDurationMs: movementDuration(settings.movementSpeed),
        canMove: async () =>
          isCurrent() &&
          (await getAppSettings()).autoWander &&
          visualStateRef.current === "idle",
        signal: abortController.signal,
      });
    }
    void startMotion().catch((error: unknown) => {
      console.error("Failed to start local motion engine", error);
    });
    return () => {
      abortController.abort();
      if (wanderGenerationRef.current === generation) {
        setMovementDirection("none");
      }
    };
  }, [
    initialized,
    ready,
    dragging,
    wanderCooldownUntil,
    settings.autoWander,
    settings.wanderIntervalSeconds,
    settings.movementSpeed,
    settings.petSize,
    !["idle", "walk"].includes(visualState),
    applyPetState,
    applyVisualState,
  ]);

  async function emitBubblePlacement(placement: BubblePlacement) {
    await emitTo("chat-bubble-window", BUBBLE_PLACEMENT_CHANGED, placement);
  }

  async function syncBubblePlacement() {
    const placement = await invoke<BubblePlacement>(
      "sync_chat_bubble_position",
    );
    await emitBubblePlacement(placement);
  }

  async function wakeIfNeeded() {
    if (visualStateRef.current === "sleep") {
      stopTimedVisual();
      poseDirectorRef.current = wakePoseDirector(poseDirectorRef.current!);
      applyPetState(
        await updatePetState({ activity: "idle", mood: "neutral" }),
      );
      refreshDirectedPose(null);
    }
  }

  async function forceOpenInteractiveBubble() {
    await wakeIfNeeded();
    await invoke<BubblePlacement>("open_chat_bubble");
    await runtimeRef.current?.recordPetClick();
  }

  async function openBubble() {
    await forceOpenInteractiveBubble();
  }

  async function toggleAutoWander() {
    const next = await updateAppSettings({
      ...settingsRef.current,
      autoWander: !settingsRef.current.autoWander,
    });
    settingsRef.current = next;
    setSettings(next);
    await Promise.all([
      emitTo("chat-bubble-window", SETTINGS_CHANGED, next),
      emitTo("settings-window", SETTINGS_CHANGED, next),
    ]);
  }

  async function toggleSleep() {
    const sleeping = visualStateRef.current === "sleep";
    stopTimedVisual();
    const next = await updatePetState(
      sleeping
        ? { activity: "idle", mood: "neutral" }
        : { activity: "sleeping", mood: "sleepy" },
    );
    poseDirectorRef.current = sleeping
      ? wakePoseDirector(poseDirectorRef.current!)
      : { ...poseDirectorRef.current!, sleepRequested: true };
    applyPetState(next);
    refreshDirectedPose(null);
  }

  function openContextMenu() {
    void showPetContextMenu({
      autoWander: settingsRef.current.autoWander,
      sleeping: visualStateRef.current === "sleep",
      onChat: () => void forceOpenInteractiveBubble(),
      onSettings: () => void invoke("open_settings_window"),
      onToggleAutoWander: () => void toggleAutoWander(),
      onToggleSleep: () => void toggleSleep(),
      onClearConversation: () => {
        if (
          window.confirm(
            "Clear only the recent conversation? Long-term memories will be kept.",
          )
        ) {
          void clearCurrentConversation()
            .then(async () => {
              await runtimeRef.current?.clearRecentConversation();
              await emitTo("chat-bubble-window", BUBBLE_CONVERSATION_CLEARED);
            })
            .catch((error: unknown) =>
              console.error("Failed to clear current conversation", error),
            );
        }
      },
      onQuit: () => {
        void runtimeRef.current
          ?.recordAppClosing()
          .finally(() => void invoke("quit_app"));
      },
    }).catch((error: unknown) =>
      console.error("Failed to open Pet context menu", error),
    );
  }

  async function finishDrag(position: PetPosition) {
    try {
      const legalPosition = await invoke<PetPosition>(
        "set_pet_position",
        position,
      );
      const next = await updatePetState(legalPosition);
      applyPetState(next);
      await runtimeRef.current?.recordPetDrag(legalPosition);
      await syncBubblePlacement();
      setWanderCooldownUntil(Date.now() + DRAG_WANDER_COOLDOWN_MS);
    } finally {
      setDragging(false);
    }
  }

  function beginPetDrag() {
    // Invalidate the current wander generation synchronously. Native dragging can finish before
    // React runs the motion effect cleanup, so stale in-flight position invokes must already be
    // unable to persist or seed the next loop.
    wanderGenerationRef.current += 1;
    latestMotionPositionRef.current = null;
    setMovementDirection("none");
    setDragging(true);
  }

  return (
    <main
      className="pet-window-shell"
      data-ready={ready}
      data-dragging={dragging}
    >
      <PetView
        name={settings.petName}
        opacity={petState.opacity}
        visualState={visualState}
        movementDirection={movementDirection}
        pack={petPack}
        onClick={() => void openBubble()}
        onContextMenu={openContextMenu}
        onDragStart={beginPetDrag}
        onDragEnd={(position) => void finishDrag(position)}
        onDragCancel={() => setDragging(false)}
      />
    </main>
  );
}

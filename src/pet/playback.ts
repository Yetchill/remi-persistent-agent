import { estimateTalkDuration, type PetVisualState } from "./animation";
import {
  advanceIdleBehavior,
  applyPoseIntent,
  createPoseDirectorState,
  nextPoseWakeAt,
  resolveDirectedPose,
  resumePendingInteractionEmote,
} from "./poseDirector";

/** One clock for conversation, scenes and occasional gestures. Individual frames run in the WebView. */
export class PosePlayer {
  private state = createPoseDirectorState();
  private thinking = false;
  private walking = false;
  private talkUntil = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private afterTalk?: () => void;
  dragging = false;
  pose: PetVisualState = "idle";

  constructor(private display: (pose: PetVisualState) => void) {}

  start() {
    this.running = true;
    this.render();
  }
  stop() {
    this.running = false;
    clearTimeout(this.timer);
  }

  rest(sleeping: boolean) {
    this.interrupt();
    this.state = { ...createPoseDirectorState(), sleepRequested: sleeping };
    this.render();
  }

  beginMessage(text: string) {
    this.interrupt();
    const { state, intent } = applyPoseIntent(this.state, text);
    this.state = state;
    this.thinking = intent !== "sleep";
    this.render();
  }

  speak(text: string, afterTalk?: () => void) {
    if (this.state.sleepRequested) return;
    this.interrupt();
    this.talkUntil = Date.now() + estimateTalkDuration(text);
    this.afterTalk = afterTalk;
    this.render();
  }

  finishMessage() {
    if (!this.thinking) return;
    this.thinking = false;
    this.state = resumePendingInteractionEmote(this.state);
    this.render();
  }

  move(walking: boolean) {
    this.walking = walking;
    this.render();
  }

  drag(dragging: boolean) {
    this.dragging = dragging;
    if (dragging) this.walking = false;
    this.render();
  }

  private interrupt() {
    this.talkUntil = 0;
    this.thinking = false;
    this.walking = false;
    this.afterTalk = undefined;
  }

  private render = () => {
    clearTimeout(this.timer);
    if (!this.running) return;
    const now = Date.now();
    if (this.talkUntil && now >= this.talkUntil) {
      this.talkUntil = 0;
      this.state = resumePendingInteractionEmote(this.state, now);
      this.afterTalk?.();
      this.afterTalk = undefined;
    }
    const signals = {
      thinking: this.thinking,
      talking: !!this.talkUntil,
      walking: this.walking,
      dragging: this.dragging,
      interactionOverrideScene: this.thinking || !!this.talkUntil,
    };
    this.state = advanceIdleBehavior(this.state, signals, now);
    const pose = resolveDirectedPose(this.state, signals, now);
    if (pose !== this.pose) {
      this.pose = pose;
      this.display(pose);
    }
    if (pose === "sleep") return;
    const wake = Math.min(
      this.talkUntil || Infinity,
      nextPoseWakeAt(this.state),
    );
    this.timer = setTimeout(this.render, Math.max(1, wake - now));
  };
}

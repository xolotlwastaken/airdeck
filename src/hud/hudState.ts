import type {
  ActionId,
  AppMode,
  ContinuousChannelUpdate,
  GestureEvent,
  GestureState,
  GestureType,
  HudVisualState,
  Landmarks21,
  Point3,
  PointerUpdate,
  Settings,
  WindowActionKind,
} from "../contracts/gestures";

/** Extra event documented in src/hud/README.md for 21-point Stark debug skeleton */
export const LANDMARKS_EVENT = "airdeck://landmarks" as const;

/** Exact HUD fade-out duration from docs/STATE_MACHINE.md */
export const TRIGGER_FADE_MS = 800;

/** Mode toggle badge fade-out duration */
export const MODE_BADGE_FADE_MS = 800;

/** Pointer ring radius range (shrinks as pinch 0 -> 1) */
export const POINTER_RADIUS_MAX = 22;
export const POINTER_RADIUS_MIN = 9;

/** Pointer Mode v2 HUD timings & coasting alpha from docs/STATE_MACHINE.md */
export const POINTER_FADE_IN_MS = 120;
export const POINTER_FADE_OUT_MS = 400;
export const POINTER_COASTING_ALPHA = 0.5;
export const POINTER_WINDOW_ACTION_FLASH_MS = 700;
const POINTER_WINDOW_ACTION_COMPLETE_THRESHOLD = 0.9;

/** Canonical MediaPipe 21-edge hand skeleton connections */
export const HAND_CONNECTIONS: readonly (readonly [number, number])[] = [
  // Thumb
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  // Index
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  // Palm + Middle
  [5, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  // Palm + Ring
  [9, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  // Palm + Pinky
  [13, 17],
  [17, 18],
  [18, 19],
  [19, 20],
  // Wrist to pinky MCP
  [0, 17],
] as const;

export const FINGERTIP_INDICES: ReadonlySet<number> = new Set([4, 8, 12, 16, 20]);

const DEFAULT_ANCHOR: Point3 = { x: 0.5, y: 0.5, z: 0 };

export interface HudRuntimeState {
  gesture: GestureType | null;
  state: GestureState;
  progress: number;
  anchor: Point3;
  label?: string;
  volume?: number;
  scrollVelocity: number;
  continuousChannel: "volume" | "scroll" | null;
  triggeredAt: number | null;
  triggeredGesture: GestureType | null;
  triggeredLabel: string | null;
  triggeredAnchor: Point3 | null;
  debugHud: boolean;
  /** Auto-on while Window Mode or Pointer Mode is active: shows the tracked hand skeleton without Debug HUD. */
  handPreview?: boolean;
  debugSkeleton: Landmarks21 | null;
  paused: boolean;
  idle?: boolean;
  pointerMode: boolean;
  pointer: PointerUpdate | null;
  pointerFadeInAt: number | null;
  pointerFadeOutAt: number | null;
  pointerFadeOutFromAlpha: number;
  pointerWindowActionFlash: {
    kind: WindowActionKind;
    x: number;
    y: number;
    startedAt: number;
  } | null;
  modeBadgeAt: number | null;
  modeBadgeLabel: "POINTER MODE ON" | "POINTER MODE OFF" | null;
}

export interface HudPointerWindowActionRenderState {
  kind: WindowActionKind;
  progress: number;
  label: "CLOSE" | "MAXIMISE" | "MINIMISE";
  x: number;
  y: number;
  accent: "red" | "cyan";
}

export interface HudPointerWindowActionFlashRenderState {
  kind: WindowActionKind;
  label: "CLOSED" | "MAXIMISED" | "MINIMISED";
  x: number;
  y: number;
  alpha: number;
  accent: "red" | "cyan";
}

export interface HudPointerRenderState {
  x: number;
  y: number;
  phase: PointerUpdate["phase"];
  pinch: number;
  radius: number;
  brightness: number;
  tracking: "live" | "coasting";
  alpha: number;
  dashed: boolean;
}

export interface HudModeBadgeRenderState {
  label: "POINTER MODE ON" | "POINTER MODE OFF";
  alpha: number;
  progress: number;
  pointerMode: boolean;
}

export interface HudRenderFrame {
  visual: HudVisualState;
  continuousChannel: "volume" | "scroll" | null;
  scrollVelocity: number;
  triggerProgress: number;
  triggerAlpha: number;
  shouldRenderSkeleton: boolean;
  pointer: HudPointerRenderState | null;
  pointerWindowAction: HudPointerWindowActionRenderState | null;
  pointerWindowActionFlash: HudPointerWindowActionFlashRenderState | null;
  modeBadge: HudModeBadgeRenderState | null;
  isIdleClean: boolean;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function clampSigned(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(-1, value));
}

function sanitizeAnchor(anchor?: Point3 | null): Point3 {
  if (!anchor) return { ...DEFAULT_ANCHOR };
  return {
    x: clamp01(anchor.x),
    y: clamp01(anchor.y),
    z: Number.isFinite(anchor.z) ? anchor.z : 0,
  };
}

export function resolveActionLabel(
  action?: ActionId,
  gesture?: GestureType | null,
): string {
  if (action) {
    switch (action) {
      case "PLAY_PAUSE":
        return "PLAY/PAUSE";
      case "NEXT_SLIDE":
        return "NEXT SLIDE";
      case "PREV_SLIDE":
        return "PREV SLIDE";
      case "SKIP_FORWARD_10":
        return "SKIP +10s";
      case "SKIP_BACK_10":
        return "SKIP -10s";
      case "MIC_TOGGLE":
        return "MIC MUTED";
      case "SET_VOLUME":
        return "VOLUME";
      case "SCROLL":
        return "SCROLL";
    }
  }

  switch (gesture) {
    case "OPEN_PALM":
      return "PLAY/PAUSE";
    case "SWIPE_RIGHT":
      return "NEXT SLIDE";
    case "SWIPE_LEFT":
      return "PREV SLIDE";
    case "MIC_MUTE":
      return "MIC MUTED";
    case "PINCH_VOLUME":
      return "VOLUME";
    case "PEACE_SCROLL":
      return "SCROLL";
    default:
      return "";
  }
}

export function createInitialHudState(debugHud = false): HudRuntimeState {
  return {
    gesture: null,
    state: "IDLE",
    progress: 0,
    anchor: { ...DEFAULT_ANCHOR },
    label: undefined,
    volume: undefined,
    scrollVelocity: 0,
    continuousChannel: null,
    triggeredAt: null,
    triggeredGesture: null,
    triggeredLabel: null,
    triggeredAnchor: null,
    debugHud,
    debugSkeleton: null,
    paused: false,
    idle: false,
    pointerMode: false,
    pointer: null,
    pointerFadeInAt: null,
    pointerFadeOutAt: null,
    pointerFadeOutFromAlpha: 1,
    pointerWindowActionFlash: null,
    modeBadgeAt: null,
    modeBadgeLabel: null,
  };
}

export function reduceGestureEvent(
  prev: HudRuntimeState,
  event: GestureEvent,
  now: number,
): HudRuntimeState {
  if (prev.paused) {
    return prev;
  }

  const anchor = sanitizeAnchor(event.anchor);

  switch (event.state) {
    case "DWELLING":
      return {
        ...prev,
        gesture: event.type,
        state: "DWELLING",
        progress: clamp01(event.progress),
        anchor,
        label: resolveActionLabel(event.action, event.type),
        continuousChannel: null,
        triggeredAt: null,
        triggeredGesture: null,
        triggeredLabel: null,
        triggeredAnchor: null,
      };

    case "TRIGGERED": {
      const label = resolveActionLabel(event.action, event.type);
      return {
        ...prev,
        gesture: event.type,
        state: "TRIGGERED",
        progress: 1,
        anchor,
        label,
        continuousChannel: null,
        triggeredAt: now,
        triggeredGesture: event.type,
        triggeredLabel: label,
        triggeredAnchor: anchor,
      };
    }

    case "CONTINUOUS_ACTIVE": {
      const channel =
        event.type === "PEACE_SCROLL"
          ? "scroll"
          : event.type === "PINCH_VOLUME"
            ? "volume"
            : prev.continuousChannel;
      return {
        ...prev,
        gesture: event.type,
        state: "CONTINUOUS_ACTIVE",
        progress: 1,
        anchor,
        label: resolveActionLabel(event.action, event.type),
        continuousChannel: channel,
        volume: channel === "volume" ? (prev.volume ?? 0.5) : prev.volume,
        triggeredAt: null,
        triggeredGesture: null,
        triggeredLabel: null,
        triggeredAnchor: null,
      };
    }

    case "COOLDOWN":
      return {
        ...prev,
        state: "COOLDOWN",
        progress: 0,
        continuousChannel: null,
        scrollVelocity: 0,
      };

    case "IDLE":
      return {
        ...prev,
        gesture: null,
        state: "IDLE",
        progress: 0,
        label: undefined,
        continuousChannel: null,
        scrollVelocity: 0,
      };
  }
}

export function reduceContinuousEvent(
  prev: HudRuntimeState,
  event: ContinuousChannelUpdate,
  _now: number,
): HudRuntimeState {
  if (prev.paused) {
    return prev;
  }

  if (!event.active) {
    return {
      ...prev,
      gesture: prev.state === "CONTINUOUS_ACTIVE" ? null : prev.gesture,
      state: prev.state === "CONTINUOUS_ACTIVE" ? "IDLE" : prev.state,
      progress: 0,
      continuousChannel: null,
      scrollVelocity: 0,
    };
  }

  if (event.channel === "volume") {
    return {
      ...prev,
      gesture: "PINCH_VOLUME",
      state: "CONTINUOUS_ACTIVE",
      progress: 1,
      volume: clamp01(event.value),
      label: "VOLUME",
      continuousChannel: "volume",
      triggeredAt: null,
      triggeredGesture: null,
      triggeredLabel: null,
      triggeredAnchor: null,
    };
  }

  return {
    ...prev,
    gesture: "PEACE_SCROLL",
    state: "CONTINUOUS_ACTIVE",
    progress: 1,
    scrollVelocity: clampSigned(event.value),
    label: "SCROLL",
    continuousChannel: "scroll",
    triggeredAt: null,
    triggeredGesture: null,
    triggeredLabel: null,
    triggeredAnchor: null,
  };
}

export function reduceTrackingEvent(
  prev: HudRuntimeState,
  payload: { paused: boolean },
): HudRuntimeState {
  const paused = Boolean(payload.paused);
  if (paused) {
    return {
      ...prev,
      paused: true,
      gesture: null,
      state: "IDLE",
      progress: 0,
      label: undefined,
      continuousChannel: null,
      scrollVelocity: 0,
      triggeredAt: null,
      triggeredGesture: null,
      triggeredLabel: null,
      triggeredAnchor: null,
      debugSkeleton: null,
      pointer: null,
      pointerFadeInAt: null,
      pointerFadeOutAt: null,
      pointerFadeOutFromAlpha: 1,
      pointerWindowActionFlash: null,
    };
  }
  return {
    ...prev,
    paused: false,
  };
}

export function reduceHudAppModeEvent(
  prev: HudRuntimeState,
  payload: { mode: AppMode },
): HudRuntimeState {
  if (payload.mode === "off") {
    return {
      ...reduceTrackingEvent(prev, { paused: true }),
      idle: false,
    };
  }
  if (payload.mode === "idle") {
    return {
      ...reduceTrackingEvent(prev, { paused: true }),
      paused: false,
      idle: true,
      pointerMode: false,
      modeBadgeAt: null,
      modeBadgeLabel: null,
    };
  }
  return {
    ...prev,
    paused: false,
    idle: false,
  };
}

function computePointerVisibilityAlpha(
  state: HudRuntimeState,
  now: number,
): number {
  if (!state.pointer) return 0;
  if (state.pointer.active) {
    if (state.pointerFadeInAt === null) return 1;
    const elapsed = Math.max(0, now - state.pointerFadeInAt);
    return clamp01(elapsed / POINTER_FADE_IN_MS);
  }
  if (state.pointerFadeOutAt === null) return 0;
  const elapsed = Math.max(0, now - state.pointerFadeOutAt);
  if (elapsed >= POINTER_FADE_OUT_MS) return 0;
  return (
    state.pointerFadeOutFromAlpha * clamp01(1 - elapsed / POINTER_FADE_OUT_MS)
  );
}

export function resolveWindowActionLabel(
  kind: WindowActionKind,
): "CLOSE" | "MAXIMISE" | "MINIMISE" {
  switch (kind) {
    case "close":
      return "CLOSE";
    case "maximize":
      return "MAXIMISE";
    case "minimize":
      return "MINIMISE";
  }
}

export function resolveWindowActionFlashLabel(
  kind: WindowActionKind,
): "CLOSED" | "MAXIMISED" | "MINIMISED" {
  switch (kind) {
    case "close":
      return "CLOSED";
    case "maximize":
      return "MAXIMISED";
    case "minimize":
      return "MINIMISED";
  }
}

export function reducePointerEvent(
  prev: HudRuntimeState,
  update: PointerUpdate,
  now: number = update.timestamp,
): HudRuntimeState {
  if (prev.paused) {
    return {
      ...prev,
      pointer: null,
      pointerFadeInAt: null,
      pointerFadeOutAt: null,
      pointerFadeOutFromAlpha: 1,
      pointerWindowActionFlash: null,
    };
  }

  if (update.active) {
    const wasActive = prev.pointer !== null && prev.pointer.active;
    let pointerFadeInAt = prev.pointerFadeInAt;
    if (!wasActive) {
      const currentAlpha =
        prev.pointer !== null && prev.pointerFadeOutAt !== null
          ? computePointerVisibilityAlpha(prev, now)
          : 0;
      pointerFadeInAt =
        currentAlpha > 0 ? now - currentAlpha * POINTER_FADE_IN_MS : now;
    }

    const nextX = clamp01(update.x);
    const nextY = clamp01(update.y);
    const prevAction = prev.pointer?.windowAction ?? null;
    const nextAction = update.windowAction
      ? {
          kind: update.windowAction.kind,
          progress: clamp01(update.windowAction.progress),
        }
      : null;

    let pointerWindowActionFlash = prev.pointerWindowActionFlash;
    if (nextAction !== null) {
      pointerWindowActionFlash = null;
    } else if (
      prevAction !== null &&
      prevAction.progress >= POINTER_WINDOW_ACTION_COMPLETE_THRESHOLD
    ) {
      pointerWindowActionFlash = {
        kind: prevAction.kind,
        x: nextX,
        y: nextY,
        startedAt: now,
      };
    }

    return {
      ...prev,
      pointer: {
        x: nextX,
        y: nextY,
        phase: update.phase,
        pinch: clamp01(update.pinch),
        active: true,
        tracking: update.tracking ?? "live",
        windowAction: nextAction,
        timestamp: update.timestamp,
      },
      pointerFadeInAt,
      pointerFadeOutAt: null,
      pointerFadeOutFromAlpha: 1,
      pointerWindowActionFlash,
    };
  }

  if (prev.pointer === null) {
    return prev;
  }
  if (!prev.pointer.active) {
    // Already fading out: preserve last position and original fade-out start time
    return prev;
  }

  const currentAlpha = computePointerVisibilityAlpha(prev, now);
  return {
    ...prev,
    pointer: {
      ...prev.pointer,
      active: false,
      windowAction: null,
      timestamp: update.timestamp,
    },
    pointerFadeInAt: null,
    pointerFadeOutAt: now,
    pointerFadeOutFromAlpha: currentAlpha,
  };
}

export function reduceModeEvent(
  prev: HudRuntimeState,
  payload: { pointer: boolean },
  now: number,
): HudRuntimeState {
  const nextPointerMode = Boolean(payload.pointer);
  if (nextPointerMode === prev.pointerMode) {
    return prev;
  }
  return {
    ...prev,
    pointerMode: nextPointerMode,
    pointer: nextPointerMode ? prev.pointer : null,
    pointerFadeInAt:
      nextPointerMode && prev.pointer?.active ? now : null,
    pointerFadeOutAt: null,
    pointerFadeOutFromAlpha: 1,
    pointerWindowActionFlash: nextPointerMode
      ? prev.pointerWindowActionFlash
      : null,
    modeBadgeAt: now,
    modeBadgeLabel: nextPointerMode ? "POINTER MODE ON" : "POINTER MODE OFF",
  };
}

export function reduceSettingsEvent(
  prev: HudRuntimeState,
  settings: Settings,
): HudRuntimeState {
  return {
    ...prev,
    debugHud: Boolean(settings.debugHud),
  };
}

export function reduceLandmarksEvent(
  prev: HudRuntimeState,
  landmarks: Landmarks21 | null,
): HudRuntimeState {
  if (prev.paused) {
    return { ...prev, debugSkeleton: null };
  }
  if (!landmarks || landmarks.length !== 21) {
    return { ...prev, debugSkeleton: null };
  }
  return {
    ...prev,
    debugSkeleton: landmarks,
  };
}

export function reduceHudVisualEvent(
  prev: HudRuntimeState,
  visual: HudVisualState,
  now: number,
): HudRuntimeState {
  const anchor = sanitizeAnchor(visual.anchor);
  const isTriggered = visual.state === "TRIGGERED" && visual.visible;
  return {
    ...prev,
    gesture: visual.gesture,
    state: visual.state,
    progress: clamp01(visual.progress),
    anchor,
    label: visual.label,
    volume:
      visual.volume !== undefined ? clamp01(visual.volume) : prev.volume,
    continuousChannel:
      visual.state === "CONTINUOUS_ACTIVE"
        ? visual.gesture === "PEACE_SCROLL"
          ? "scroll"
          : "volume"
        : null,
    triggeredAt: isTriggered ? now : null,
    triggeredGesture: isTriggered ? visual.gesture : null,
    triggeredLabel: isTriggered
      ? (visual.label ?? resolveActionLabel(undefined, visual.gesture))
      : null,
    triggeredAnchor: isTriggered ? anchor : null,
    debugSkeleton:
      visual.debugSkeleton !== undefined
        ? visual.debugSkeleton
        : prev.debugSkeleton,
    paused: visual.paused,
  };
}

export function computeHudRenderFrame(
  state: HudRuntimeState,
  now: number,
): HudRenderFrame {
  const shouldRenderSkeleton =
    !state.paused &&
    !state.idle &&
    (state.debugHud || Boolean(state.handPreview)) &&
    state.debugSkeleton !== null &&
    state.debugSkeleton.length === 21;

  let pointer: HudPointerRenderState | null = null;
  if (!state.paused && state.pointerMode && state.pointer !== null) {
    const isFadingOut =
      !state.pointer.active &&
      state.pointerFadeOutAt !== null &&
      Math.max(0, now - state.pointerFadeOutAt) < POINTER_FADE_OUT_MS;

    if (state.pointer.active || isFadingOut) {
      const fadeAlpha = computePointerVisibilityAlpha(state, now);
      const tracking: "live" | "coasting" =
        state.pointer.tracking ?? "live";
      const dashed = tracking === "coasting";
      const alpha = fadeAlpha * (dashed ? POINTER_COASTING_ALPHA : 1);
      const pinch = clamp01(state.pointer.pinch);

      pointer = {
        x: clamp01(state.pointer.x),
        y: clamp01(state.pointer.y),
        phase: state.pointer.phase,
        pinch,
        radius:
          POINTER_RADIUS_MAX -
          pinch * (POINTER_RADIUS_MAX - POINTER_RADIUS_MIN),
        brightness: 0.5 + 0.5 * pinch,
        tracking,
        alpha,
        dashed,
      };
    }
  }

  let pointerWindowAction: HudPointerWindowActionRenderState | null = null;
  if (
    !state.paused &&
    state.pointerMode &&
    state.pointer !== null &&
    state.pointer.active &&
    state.pointer.windowAction
  ) {
    const kind = state.pointer.windowAction.kind;
    pointerWindowAction = {
      kind,
      progress: clamp01(state.pointer.windowAction.progress),
      label: resolveWindowActionLabel(kind),
      x: clamp01(state.pointer.x),
      y: clamp01(state.pointer.y),
      accent: kind === "close" ? "red" : "cyan",
    };
  }

  let pointerWindowActionFlash: HudPointerWindowActionFlashRenderState | null =
    null;
  if (
    !state.paused &&
    state.pointerMode &&
    state.pointerWindowActionFlash !== null
  ) {
    const elapsed = Math.max(0, now - state.pointerWindowActionFlash.startedAt);
    if (elapsed < POINTER_WINDOW_ACTION_FLASH_MS) {
      const progress = elapsed / POINTER_WINDOW_ACTION_FLASH_MS;
      const alpha = 1 - progress * progress;
      const kind = state.pointerWindowActionFlash.kind;
      pointerWindowActionFlash = {
        kind,
        label: resolveWindowActionFlashLabel(kind),
        x: state.pointerWindowActionFlash.x,
        y: state.pointerWindowActionFlash.y,
        alpha,
        accent: kind === "close" ? "red" : "cyan",
      };
    }
  }

  let modeBadge: HudModeBadgeRenderState | null = null;
  if (state.modeBadgeAt !== null && state.modeBadgeLabel !== null) {
    const elapsed = Math.max(0, now - state.modeBadgeAt);
    if (elapsed < MODE_BADGE_FADE_MS) {
      const progress = elapsed / MODE_BADGE_FADE_MS;
      const fadeT = progress < 0.25 ? 0 : (progress - 0.25) / 0.75;
      const alpha = 1 - fadeT * fadeT;
      modeBadge = {
        label: state.modeBadgeLabel,
        alpha,
        progress,
        pointerMode: state.pointerMode,
      };
    }
  }

  if (state.paused || state.idle) {
    return {
      visual: {
        visible: false,
        gesture: null,
        state: "IDLE",
        progress: 0,
        anchor: state.anchor,
        debugSkeleton: null,
        paused: state.paused,
      },
      continuousChannel: null,
      scrollVelocity: 0,
      triggerProgress: 0,
      triggerAlpha: 0,
      shouldRenderSkeleton: false,
      pointer: null,
      pointerWindowAction: null,
      pointerWindowActionFlash: null,
      modeBadge: null,
      isIdleClean: true,
    };
  }

  // Active TRIGGERED fade-out window (800ms) takes precedence over immediate COOLDOWN/IDLE
  if (state.triggeredAt !== null) {
    const elapsed = Math.max(0, now - state.triggeredAt);
    if (elapsed < TRIGGER_FADE_MS) {
      const triggerProgress = elapsed / TRIGGER_FADE_MS;
      // Hold crisp for first 25%, then smooth ease-out fade to 0 at 800ms
      const fadeT =
        triggerProgress < 0.25 ? 0 : (triggerProgress - 0.25) / 0.75;
      const triggerAlpha = 1 - fadeT * fadeT;
      const anchor = state.triggeredAnchor ?? state.anchor;
      const gesture = state.triggeredGesture ?? state.gesture;
      const label =
        state.triggeredLabel ?? resolveActionLabel(undefined, gesture);

      return {
        visual: {
          visible: true,
          gesture,
          state: "TRIGGERED",
          progress: 1,
          anchor,
          label,
          debugSkeleton: shouldRenderSkeleton ? state.debugSkeleton : null,
          paused: false,
        },
        continuousChannel: null,
        scrollVelocity: 0,
        triggerProgress,
        triggerAlpha,
        shouldRenderSkeleton,
        pointer,
        pointerWindowAction,
        pointerWindowActionFlash,
        modeBadge,
        isIdleClean: false,
      };
    }
  }

  if (state.state === "DWELLING") {
    return {
      visual: {
        visible: true,
        gesture: state.gesture,
        state: "DWELLING",
        progress: clamp01(state.progress),
        anchor: state.anchor,
        label: state.label ?? resolveActionLabel(undefined, state.gesture),
        debugSkeleton: shouldRenderSkeleton ? state.debugSkeleton : null,
        paused: false,
      },
      continuousChannel: null,
      scrollVelocity: 0,
      triggerProgress: 0,
      triggerAlpha: 0,
      shouldRenderSkeleton,
      pointer,
      pointerWindowAction,
      pointerWindowActionFlash,
      modeBadge,
      isIdleClean: false,
    };
  }

  if (state.state === "CONTINUOUS_ACTIVE") {
    return {
      visual: {
        visible: true,
        gesture: state.gesture,
        state: "CONTINUOUS_ACTIVE",
        progress: 1,
        anchor: state.anchor,
        label: state.label,
        volume: state.volume,
        debugSkeleton: shouldRenderSkeleton ? state.debugSkeleton : null,
        paused: false,
      },
      continuousChannel: state.continuousChannel,
      scrollVelocity: state.scrollVelocity,
      triggerProgress: 0,
      triggerAlpha: 0,
      shouldRenderSkeleton,
      pointer,
      pointerWindowAction,
      pointerWindowActionFlash,
      modeBadge,
      isIdleClean: false,
    };
  }

  return {
    visual: {
      visible: false,
      gesture: null,
      state: "IDLE",
      progress: 0,
      anchor: state.anchor,
      debugSkeleton: shouldRenderSkeleton ? state.debugSkeleton : null,
      paused: false,
    },
    continuousChannel: null,
    scrollVelocity: 0,
    triggerProgress: 0,
    triggerAlpha: 0,
    shouldRenderSkeleton,
    pointer,
    pointerWindowAction,
    pointerWindowActionFlash,
    modeBadge,
    isIdleClean:
      !shouldRenderSkeleton &&
      pointer === null &&
      pointerWindowAction === null &&
      pointerWindowActionFlash === null &&
      modeBadge === null,
  };
}

import type {
  AppMode,
  ModeSwitchUpdate,
  NormRect,
  PerfStats,
  Point3,
  SnapZone,
  WindowCommand,
  WindowInfo,
  WindowPhase,
  WindowUpdate,
} from "../contracts/gestures";
import {
  MODE_BADGE_FADE_MS,
  TRIGGER_FADE_MS,
  clamp01,
  clampSigned,
} from "./hudState";

export const WINDOW_LIST_EVENT = "airdeck://window-list" as const;
export const WINDOW_COMMAND_EVENT = "airdeck://window-command" as const;
export const SWIPE_PROGRESS_EVENT = "airdeck://swipe-progress" as const;

export const WINDOW_COASTING_ALPHA = 0.5;
export const WINDOW_BADGE_FADE_MS = TRIGGER_FADE_MS;
export const MAX_WINDOW_TITLE_LEN = 24;
export const HINT_DURATION_MS = 8000;
export const HINT_TEXT = "two fingers = choose window / three fingers = desktop";
export const SWIPE_SWITCHER_HINT =
  "swipe left/right - lower fingers to select - swipe back to first = cancel";
export const RESTORE_SWITCHER_HINT = "release to restore";
export const DESKTOP_HINT = "swipe left/right to change desktop";
export const SWIPE_CHEVRON_FLASH_MS = 150;
export const DESKTOP_CHEVRON_FLASH_MS = 300;
export const SWIPE_PROGRESS_FADE_MS = 200;
export const MODE_SWITCH_FADE_MS = 200;
export const APP_MODE_TOAST_MS = 1500;

export type SwipeFlashSide = "left" | "right";

export interface SwipeProgressPayload {
  direction: SwipeFlashSide | null;
  progress: number;
}

export interface SwipeProgressRenderState {
  direction: SwipeFlashSide;
  progress: number;
  alpha: number;
}

const DEFAULT_ANCHOR: Point3 = { x: 0.5, y: 0.5, z: 0 };

export interface WindowHudRuntimeState {
  paused: boolean;
  windowMode: boolean;
  windowModeOnAt: number | null;
  hasRefreshedWindows: boolean;
  update: WindowUpdate | null;
  windowList: WindowInfo[];
  perf: PerfStats | null;
  modeBadgeAt: number | null;
  modeBadgeLabel: "WINDOW MODE ON" | "WINDOW MODE OFF" | null;
  flashBadgeAt: number | null;
  flashBadgeLabel: string | null;
  swipeFlashSide: SwipeFlashSide | null;
  swipeFlashAt: number | null;
  desktopFlashSide: SwipeFlashSide | null;
  desktopFlashAt: number | null;
  swipeProgressSide: SwipeFlashSide | null;
  swipeProgressValue: number;
  swipeProgressClearedAt: number | null;
  appMode: AppMode | null;
  appModeToastAt: number | null;
  appModeToastLabel: "IDLE MODE" | "WINDOW MODE" | "CURSOR MODE" | "NORMAL MODE" | null;
  modeSwitchProgress: number;
  modeSwitchHand: Point3 | null;
  modeSwitchNext: AppMode | null;
  modeSwitchLabel: string | null;
  modeSwitchClearedAt: number | null;
}

export interface WindowTargetFrameRenderState {
  bounds: NormRect;
  app: string;
  title: string;
  isDragging: boolean;
}

export interface WindowStatusPanelRenderState {
  modeLabel: "WINDOW MODE";
  phase: WindowPhase;
  trackingLabel: "LIVE" | "COASTING" | "NO HAND";
  trackingState: WindowUpdate["tracking"];
  windowCount: number;
  noWindowsWarning: boolean;
  fps: number | null;
  inferMs: number | null;
  delegate: "GPU" | "CPU" | null;
}

export interface WindowHintRenderState {
  text: string;
  alpha: number;
}

export interface WindowSwitcherItem {
  id: string;
  app: string;
  title: string;
  frontmost: boolean;
  minimized: boolean;
}

export interface WindowSwitcherRenderState {
  items: WindowSwitcherItem[];
  selectedIndex: number;
  flashSide: SwipeFlashSide | null;
  flashAlpha: number;
  swipeProgress: SwipeProgressRenderState | null;
}

export interface WindowGrabRenderState {
  dragDx: number;
  dragDy: number;
  snapZone: SnapZone | null;
}

export interface WindowConfirmCloseRenderState {
  progress: number;
  anchor: Point3;
  label: "MINIMISE WINDOW";
  sublabel: "open hand to cancel";
}

export interface WindowDesktopRenderState {
  label: "DESKTOP";
  flashSide: SwipeFlashSide | null;
  flashAlpha: number;
  swipeProgress: SwipeProgressRenderState | null;
}

export interface WindowNewWindowDwellState {
  progress: number;
  anchor: Point3;
  label: "NEW WINDOW";
}

export interface WindowGrabRingRenderState {
  progress: number;
  anchor: Point3;
  label: "GRAB";
}

export interface WindowBadgeRenderState {
  label: string;
  alpha: number;
  progress: number;
}

export interface WindowModeBadgeRenderState extends WindowBadgeRenderState {
  label: "WINDOW MODE ON" | "WINDOW MODE OFF";
  windowMode: boolean;
}

export interface WindowModeSwitchRingRenderState {
  progress: number;
  anchor: Point3;
  label: string;
  alpha: number;
}

export interface WindowAppModeToastRenderState extends WindowBadgeRenderState {
  label: "IDLE MODE" | "WINDOW MODE" | "CURSOR MODE" | "NORMAL MODE";
  mode: AppMode;
}

export interface WindowHudRenderFrame {
  windowMode: boolean;
  phase: WindowPhase;
  tracking: WindowUpdate["tracking"];
  overlayAlpha: number;
  hand: Point3 | null;
  cursor: { x: number; y: number } | null;
  hoverHint: string | null;
  switcher: WindowSwitcherRenderState | null;
  targetFrame: WindowTargetFrameRenderState | null;
  grab: WindowGrabRenderState | null;
  confirmClose: WindowConfirmCloseRenderState | null;
  desktop: WindowDesktopRenderState | null;
  newWindowDwell: WindowNewWindowDwellState | null;
  grabRing: WindowGrabRingRenderState | null;
  modeSwitchRing: WindowModeSwitchRingRenderState | null;
  flashBadge: WindowBadgeRenderState | null;
  modeBadge: WindowModeBadgeRenderState | null;
  appModeToast: WindowAppModeToastRenderState | null;
  statusPanel: WindowStatusPanelRenderState | null;
  hint: WindowHintRenderState | null;
  isIdleClean: boolean;
}

function sanitizePoint(point?: Point3 | null): Point3 | null {
  if (!point) return null;
  return {
    x: clamp01(point.x),
    y: clamp01(point.y),
    z: Number.isFinite(point.z) ? point.z : 0,
  };
}

function computeFadeAlpha(startedAt: number | null, now: number, durationMs: number): {
  alpha: number;
  progress: number;
} | null {
  if (startedAt === null) return null;
  const elapsed = Math.max(0, now - startedAt);
  if (elapsed >= durationMs) return null;
  const progress = elapsed / durationMs;
  const fadeT = progress < 0.25 ? 0 : (progress - 0.25) / 0.75;
  return {
    alpha: 1 - fadeT * fadeT,
    progress,
  };
}

export function truncateWindowTitle(title: string, maxLen = MAX_WINDOW_TITLE_LEN): string {
  const trimmed = title.trim();
  if (trimmed.length <= maxLen) return trimmed;
  if (maxLen <= 1) return trimmed.slice(0, maxLen);
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

export function createInitialWindowHudState(): WindowHudRuntimeState {
  return {
    paused: false,
    windowMode: false,
    windowModeOnAt: null,
    hasRefreshedWindows: false,
    update: null,
    windowList: [],
    perf: null,
    modeBadgeAt: null,
    modeBadgeLabel: null,
    flashBadgeAt: null,
    flashBadgeLabel: null,
    swipeFlashSide: null,
    swipeFlashAt: null,
    desktopFlashSide: null,
    desktopFlashAt: null,
    swipeProgressSide: null,
    swipeProgressValue: 0,
    swipeProgressClearedAt: null,
    appMode: null,
    appModeToastAt: null,
    appModeToastLabel: null,
    modeSwitchProgress: 0,
    modeSwitchHand: null,
    modeSwitchNext: null,
    modeSwitchLabel: null,
    modeSwitchClearedAt: null,
  };
}

function formatAppModeToastLabel(
  mode: AppMode,
): "IDLE MODE" | "WINDOW MODE" | "CURSOR MODE" | "NORMAL MODE" | null {
  switch (mode) {
    case "idle":
      return "IDLE MODE";
    case "window":
      return "WINDOW MODE";
    case "cursor":
      return "CURSOR MODE";
    case "normal":
      return "NORMAL MODE";
    case "off":
      return null;
  }
}

function formatModeSwitchLabel(
  next: AppMode,
  kind: ModeSwitchUpdate["kind"],
  lastAppMode: AppMode | null,
): string {
  if (next === "idle") {
    return "IDLE";
  }
  if (lastAppMode === "idle" || kind === "idle") {
    return `WAKE -> ${next.toUpperCase()}`;
  }
  return `SWITCH -> ${next.toUpperCase()}`;
}

export function reduceAppModeEvent(
  prev: WindowHudRuntimeState,
  payload: { mode: AppMode },
  now: number,
): WindowHudRuntimeState {
  const mode = payload.mode;
  const isFirst = prev.appMode === null;
  if (prev.appMode === mode) {
    return prev;
  }

  if (mode === "off") {
    return {
      ...prev,
      paused: true,
      appMode: mode,
      appModeToastAt: null,
      appModeToastLabel: null,
      modeSwitchProgress: 0,
      modeSwitchHand: null,
      modeSwitchNext: null,
      modeSwitchLabel: null,
      modeSwitchClearedAt: null,
    };
  }

  const toastLabel = isFirst ? null : formatAppModeToastLabel(mode);
  if (mode === "idle") {
    return {
      ...prev,
      paused: false,
      windowMode: false,
      update: null,
      modeBadgeAt: null,
      modeBadgeLabel: null,
      flashBadgeAt: null,
      flashBadgeLabel: null,
      appMode: mode,
      appModeToastAt: toastLabel ? now : prev.appModeToastAt,
      appModeToastLabel: toastLabel ?? prev.appModeToastLabel,
    };
  }

  return {
    ...prev,
    paused: false,
    appMode: mode,
    appModeToastAt: toastLabel ? now : prev.appModeToastAt,
    appModeToastLabel: toastLabel ?? prev.appModeToastLabel,
  };
}

export function reduceModeSwitchEvent(
  prev: WindowHudRuntimeState,
  update: ModeSwitchUpdate,
  now: number,
): WindowHudRuntimeState {
  if (prev.paused) {
    return prev;
  }

  const progress = clamp01(update.progress);
  const hand = update.hand
    ? sanitizePoint({ x: update.hand.x, y: update.hand.y, z: 0 })
    : null;

  if (progress > 0) {
    const label =
      prev.modeSwitchProgress > 0 &&
      prev.modeSwitchClearedAt === null &&
      prev.modeSwitchNext === update.next &&
      prev.modeSwitchLabel?.startsWith("WAKE -> ")
        ? prev.modeSwitchLabel
        : formatModeSwitchLabel(update.next, update.kind, prev.appMode);
    return {
      ...prev,
      modeSwitchProgress: progress,
      modeSwitchHand: hand ?? prev.modeSwitchHand ?? { ...DEFAULT_ANCHOR },
      modeSwitchNext: update.next,
      modeSwitchLabel: label,
      modeSwitchClearedAt: null,
    };
  }

  if (prev.modeSwitchNext === null || prev.modeSwitchProgress <= 0) {
    return prev;
  }
  if (prev.modeSwitchClearedAt !== null) {
    return prev;
  }

  return {
    ...prev,
    modeSwitchClearedAt: now,
  };
}

export function reduceWindowModeEvent(
  prev: WindowHudRuntimeState,
  payload: { window: boolean },
  now: number,
): WindowHudRuntimeState {
  const nextWindowMode = Boolean(payload.window);
  if (nextWindowMode === prev.windowMode) {
    return prev;
  }
  return {
    ...prev,
    windowMode: nextWindowMode,
    windowModeOnAt: nextWindowMode ? now : null,
    hasRefreshedWindows: nextWindowMode ? prev.hasRefreshedWindows : false,
    update: nextWindowMode ? prev.update : null,
    modeBadgeAt: now,
    modeBadgeLabel: nextWindowMode ? "WINDOW MODE ON" : "WINDOW MODE OFF",
    swipeFlashSide: nextWindowMode ? prev.swipeFlashSide : null,
    swipeFlashAt: nextWindowMode ? prev.swipeFlashAt : null,
    desktopFlashSide: nextWindowMode ? prev.desktopFlashSide : null,
    desktopFlashAt: nextWindowMode ? prev.desktopFlashAt : null,
    swipeProgressSide: nextWindowMode ? prev.swipeProgressSide : null,
    swipeProgressValue: nextWindowMode ? prev.swipeProgressValue : 0,
    swipeProgressClearedAt: nextWindowMode ? prev.swipeProgressClearedAt : null,
  };
}

export function reduceWindowListEvent(
  prev: WindowHudRuntimeState,
  windows: WindowInfo[],
): WindowHudRuntimeState {
  return {
    ...prev,
    hasRefreshedWindows: true,
    windowList: Array.isArray(windows) ? windows : [],
  };
}

export function reduceWindowPerfEvent(
  prev: WindowHudRuntimeState,
  perf: PerfStats,
): WindowHudRuntimeState {
  if (
    prev.perf &&
    prev.perf.fps === perf.fps &&
    prev.perf.inferMs === perf.inferMs &&
    prev.perf.delegate === perf.delegate &&
    prev.perf.handFound === perf.handFound &&
    prev.perf.mode === perf.mode
  ) {
    return prev;
  }
  return {
    ...prev,
    perf,
  };
}

export function reduceWindowUpdateEvent(
  prev: WindowHudRuntimeState,
  update: WindowUpdate,
  now: number = update.timestamp,
): WindowHudRuntimeState {
  if (prev.paused) {
    return prev;
  }

  let flashBadgeAt = prev.flashBadgeAt;
  let flashBadgeLabel = prev.flashBadgeLabel;

  // Trigger 800ms flash badge if new_window dwell completes or transitions to idle after near-complete dwell
  if (update.phase === "new_window" && update.progress >= 1) {
    flashBadgeAt = now;
    flashBadgeLabel = "NEW WINDOW";
  } else if (
    prev.update?.phase === "new_window" &&
    prev.update.progress >= 0.85 &&
    update.phase === "idle" &&
    flashBadgeLabel !== "NEW WINDOW"
  ) {
    flashBadgeAt = now;
    flashBadgeLabel = "NEW WINDOW";
  }

  let swipeFlashSide = prev.swipeFlashSide;
  let swipeFlashAt = prev.swipeFlashAt;

  if (prev.update?.phase === "selecting" && update.phase === "selecting") {
    if (
      prev.update.selectedIndex >= 0 &&
      update.selectedIndex >= 0 &&
      update.selectedIndex !== prev.update.selectedIndex
    ) {
      swipeFlashSide =
        update.selectedIndex > prev.update.selectedIndex ? "right" : "left";
      swipeFlashAt = now;
    }
  } else {
    swipeFlashSide = null;
    swipeFlashAt = null;
  }

  const desktopFlashSide =
    update.phase === "desktop" ? prev.desktopFlashSide : null;
  const desktopFlashAt =
    update.phase === "desktop" ? prev.desktopFlashAt : null;

  const keepSwipeProgress =
    (update.phase === "selecting" || update.phase === "desktop") &&
    prev.update?.phase === update.phase;

  return {
    ...prev,
    update: {
      ...update,
      progress: clamp01(update.progress),
      grabProgress: clamp01(update.grabProgress ?? 0),
      dragDx: clampSigned(update.dragDx),
      dragDy: clampSigned(update.dragDy),
      hand: sanitizePoint(update.hand),
      cursor: null,
    },
    flashBadgeAt,
    flashBadgeLabel,
    swipeFlashSide,
    swipeFlashAt,
    desktopFlashSide,
    desktopFlashAt,
    swipeProgressSide: keepSwipeProgress ? prev.swipeProgressSide : null,
    swipeProgressValue: keepSwipeProgress ? prev.swipeProgressValue : 0,
    swipeProgressClearedAt: keepSwipeProgress ? prev.swipeProgressClearedAt : null,
  };
}

export function reduceSwipeProgressEvent(
  prev: WindowHudRuntimeState,
  payload: SwipeProgressPayload,
  now: number,
): WindowHudRuntimeState {
  if (prev.paused) {
    return prev;
  }

  if (payload.direction === "left" || payload.direction === "right") {
    return {
      ...prev,
      swipeProgressSide: payload.direction,
      swipeProgressValue: clamp01(payload.progress),
      swipeProgressClearedAt: null,
    };
  }

  if (prev.swipeProgressSide === null) {
    return prev;
  }
  if (prev.swipeProgressClearedAt !== null) {
    return prev;
  }
  return {
    ...prev,
    swipeProgressClearedAt: now,
  };
}

export function reduceWindowCommandEvent(
  prev: WindowHudRuntimeState,
  command: WindowCommand,
  now: number,
): WindowHudRuntimeState {
  if (prev.paused) {
    return prev;
  }

  if (command.type === "new_window") {
    return {
      ...prev,
      flashBadgeAt: now,
      flashBadgeLabel: "NEW WINDOW",
    };
  }

  if (command.type === "mission_control") {
    return {
      ...prev,
      flashBadgeAt: now,
      flashBadgeLabel: command.kind === "app" ? "APP EXPOSÉ" : "MISSION CONTROL",
    };
  }

  if (command.type === "switch_desktop") {
    return {
      ...prev,
      desktopFlashSide: command.direction,
      desktopFlashAt: now,
    };
  }

  return prev;
}

export function reduceWindowTrackingEvent(
  prev: WindowHudRuntimeState,
  payload: { paused: boolean },
): WindowHudRuntimeState {
  const paused = Boolean(payload.paused);
  if (paused) {
    return {
      ...prev,
      paused: true,
      windowModeOnAt: null,
      update: null,
      modeBadgeAt: null,
      modeBadgeLabel: null,
      flashBadgeAt: null,
      flashBadgeLabel: null,
      swipeFlashSide: null,
      swipeFlashAt: null,
      desktopFlashSide: null,
      desktopFlashAt: null,
      swipeProgressSide: null,
      swipeProgressValue: 0,
      swipeProgressClearedAt: null,
      appModeToastAt: null,
      appModeToastLabel: null,
      modeSwitchProgress: 0,
      modeSwitchHand: null,
      modeSwitchNext: null,
      modeSwitchLabel: null,
      modeSwitchClearedAt: null,
    };
  }
  return {
    ...prev,
    paused: false,
  };
}

export function computeWindowHudRenderFrame(
  state: WindowHudRuntimeState,
  now: number,
): WindowHudRenderFrame {
  if (state.paused) {
    return {
      windowMode: state.windowMode,
      phase: "idle",
      tracking: "lost",
      overlayAlpha: 1,
      hand: null,
      cursor: null,
      hoverHint: null,
      switcher: null,
      targetFrame: null,
      grab: null,
      confirmClose: null,
      desktop: null,
      newWindowDwell: null,
      grabRing: null,
      modeSwitchRing: null,
      flashBadge: null,
      modeBadge: null,
      appModeToast: null,
      statusPanel: null,
      hint: null,
      isIdleClean: true,
    };
  }

  const modeFade = computeFadeAlpha(state.modeBadgeAt, now, MODE_BADGE_FADE_MS);
  const modeBadge: WindowModeBadgeRenderState | null =
    modeFade && state.modeBadgeLabel
      ? {
          label: state.modeBadgeLabel,
          alpha: modeFade.alpha,
          progress: modeFade.progress,
          windowMode: state.windowMode,
        }
      : null;

  const toastFade = computeFadeAlpha(state.appModeToastAt, now, APP_MODE_TOAST_MS);
  const appModeToast: WindowAppModeToastRenderState | null =
    toastFade && state.appModeToastLabel && state.appMode && state.appMode !== "off"
      ? {
          label: state.appModeToastLabel,
          alpha: toastFade.alpha,
          progress: toastFade.progress,
          mode: state.appMode,
        }
      : null;

  let modeSwitchRing: WindowModeSwitchRingRenderState | null = null;
  if (state.modeSwitchNext !== null && state.modeSwitchProgress > 0) {
    const label =
      state.modeSwitchLabel ??
      formatModeSwitchLabel(state.modeSwitchNext, undefined, state.appMode);
    const anchor = state.modeSwitchHand ?? { ...DEFAULT_ANCHOR };
    if (state.modeSwitchClearedAt === null) {
      modeSwitchRing = {
        progress: state.modeSwitchProgress,
        anchor,
        label,
        alpha: 1,
      };
    } else {
      const elapsed = Math.max(0, now - state.modeSwitchClearedAt);
      if (elapsed < MODE_SWITCH_FADE_MS) {
        modeSwitchRing = {
          progress: state.modeSwitchProgress,
          anchor,
          label,
          alpha: 1 - elapsed / MODE_SWITCH_FADE_MS,
        };
      }
    }
  }

  if (state.paused || state.appMode === "idle") {
    return {
      windowMode: false,
      phase: "idle",
      tracking: "lost",
      overlayAlpha: 1,
      hand: null,
      cursor: null,
      hoverHint: null,
      switcher: null,
      targetFrame: null,
      grab: null,
      confirmClose: null,
      desktop: null,
      newWindowDwell: null,
      grabRing: null,
      modeSwitchRing: state.paused ? null : modeSwitchRing,
      flashBadge: null,
      modeBadge: null,
      appModeToast: state.paused ? null : appModeToast,
      statusPanel: null,
      hint: null,
      isIdleClean: state.paused
        ? true
        : modeSwitchRing === null && appModeToast === null,
    };
  }

  const flashFade = computeFadeAlpha(state.flashBadgeAt, now, WINDOW_BADGE_FADE_MS);
  const flashBadge: WindowBadgeRenderState | null =
    flashFade && state.flashBadgeLabel
      ? {
          label: state.flashBadgeLabel,
          alpha: flashFade.alpha,
          progress: flashFade.progress,
        }
      : null;

  const update = state.windowMode ? state.update : null;
  const phase: WindowPhase = update ? update.phase : "idle";
  const tracking: WindowUpdate["tracking"] = update ? update.tracking : "lost";
  const isPhaseActive = update !== null && phase !== "idle" && tracking !== "lost";
  const grabProgress = update ? clamp01(update.grabProgress ?? 0) : 0;
  const grabRing: WindowGrabRingRenderState | null =
    update !== null &&
    tracking !== "lost" &&
    (phase === "idle" || phase === "selecting") &&
    grabProgress > 0
      ? {
          progress: grabProgress,
          anchor: sanitizePoint(update.hand) ?? { ...DEFAULT_ANCHOR },
          label: "GRAB",
        }
      : null;
  const overlayAlpha =
    (isPhaseActive || grabRing !== null) && tracking === "coasting"
      ? WINDOW_COASTING_ALPHA
      : 1;
  const hand = isPhaseActive ? sanitizePoint(update.hand) : null;

  let cursor: { x: number; y: number } | null = null;
  let hoverHint: string | null = null;
  let switcher: WindowSwitcherRenderState | null = null;
  let targetFrame: WindowTargetFrameRenderState | null = null;
  let grab: WindowGrabRenderState | null = null;
  let confirmClose: WindowConfirmCloseRenderState | null = null;
  let desktop: WindowDesktopRenderState | null = null;
  let newWindowDwell: WindowNewWindowDwellState | null = null;

  const computeSwipeProgress = (): SwipeProgressRenderState | null => {
    if (state.swipeProgressSide === null) return null;
    if (state.swipeProgressClearedAt === null) {
      return {
        direction: state.swipeProgressSide,
        progress: state.swipeProgressValue,
        alpha: 1,
      };
    }
    const elapsed = Math.max(0, now - state.swipeProgressClearedAt);
    if (elapsed >= SWIPE_PROGRESS_FADE_MS) return null;
    return {
      direction: state.swipeProgressSide,
      progress: state.swipeProgressValue,
      alpha: 1 - elapsed / SWIPE_PROGRESS_FADE_MS,
    };
  };

  if (isPhaseActive) {
    switch (phase) {
      case "selecting": {
        const count = Math.min(
          9,
          update.windowCount > 0 ? update.windowCount : state.windowList.length,
        );
        const items: WindowSwitcherItem[] = Array.from({ length: count }, (_, idx) => {
          const info = state.windowList[idx];
          if (info) {
            return {
              id: info.id,
              app: info.app,
              title: truncateWindowTitle(info.title),
              frontmost: info.frontmost,
              minimized: Boolean(info.minimized),
            };
          }
          return {
            id: String(idx),
            app: "Window",
            title: `#${idx + 1}`,
            frontmost: false,
            minimized: false,
          };
        });
        const selectedIndex =
          items.length > 0 && update.selectedIndex >= 0
            ? Math.min(items.length - 1, update.selectedIndex)
            : -1;
        let flashSide: SwipeFlashSide | null = null;
        let flashAlpha = 0;
        if (state.swipeFlashSide !== null && state.swipeFlashAt !== null) {
          const elapsed = Math.max(0, now - state.swipeFlashAt);
          if (elapsed < SWIPE_CHEVRON_FLASH_MS) {
            flashSide = state.swipeFlashSide;
            flashAlpha = 1 - elapsed / SWIPE_CHEVRON_FLASH_MS;
          }
        }
        const selectedItem = selectedIndex >= 0 ? items[selectedIndex] : undefined;
        cursor = null;
        hoverHint = selectedItem?.minimized
          ? RESTORE_SWITCHER_HINT
          : SWIPE_SWITCHER_HINT;
        switcher = {
          items,
          selectedIndex,
          flashSide,
          flashAlpha,
          swipeProgress: computeSwipeProgress(),
        };
        if (selectedIndex >= 0) {
          const selectedInfo = state.windowList[selectedIndex];
          if (
            selectedInfo?.bounds &&
            selectedInfo.bounds.w > 0 &&
            selectedInfo.bounds.h > 0
          ) {
            targetFrame = {
              bounds: selectedInfo.bounds,
              app: selectedInfo.app,
              title: selectedInfo.title,
              isDragging: false,
            };
          }
        }
        break;
      }

      case "grabbing": {
        const dragDx = clampSigned(update.dragDx);
        const dragDy = clampSigned(update.dragDy);
        grab = {
          dragDx,
          dragDy,
          snapZone: update.snapZone,
        };
        const draggedInfo =
          (update.selectedIndex >= 0
            ? state.windowList[update.selectedIndex]
            : undefined) ??
          state.windowList.find((w) => w.frontmost) ??
          state.windowList[0];
        if (
          draggedInfo?.bounds &&
          draggedInfo.bounds.w > 0 &&
          draggedInfo.bounds.h > 0
        ) {
          targetFrame = {
            bounds: {
              x: draggedInfo.bounds.x + dragDx,
              y: draggedInfo.bounds.y + dragDy,
              w: draggedInfo.bounds.w,
              h: draggedInfo.bounds.h,
            },
            app: draggedInfo.app,
            title: draggedInfo.title,
            isDragging: true,
          };
        }
        break;
      }

      case "confirm_close": {
        confirmClose = {
          progress: clamp01(update.progress),
          anchor: hand ?? { ...DEFAULT_ANCHOR },
          label: "MINIMISE WINDOW",
          sublabel: "open hand to cancel",
        };
        break;
      }

      case "desktop": {
        let flashSide: SwipeFlashSide | null = null;
        let flashAlpha = 0;
        if (state.desktopFlashSide !== null && state.desktopFlashAt !== null) {
          const elapsed = Math.max(0, now - state.desktopFlashAt);
          if (elapsed < DESKTOP_CHEVRON_FLASH_MS) {
            flashSide = state.desktopFlashSide;
            flashAlpha = 1 - elapsed / DESKTOP_CHEVRON_FLASH_MS;
          }
        }
        hoverHint = DESKTOP_HINT;
        desktop = {
          label: "DESKTOP",
          flashSide,
          flashAlpha,
          swipeProgress: computeSwipeProgress(),
        };
        break;
      }

      case "new_window": {
        if (update.progress < 1) {
          newWindowDwell = {
            progress: clamp01(update.progress),
            anchor: hand ?? { ...DEFAULT_ANCHOR },
            label: "NEW WINDOW",
          };
        }
        break;
      }
    }
  }

  let statusPanel: WindowStatusPanelRenderState | null = null;
  if (state.windowMode) {
    const windowCount =
      state.windowList.length > 0
        ? state.windowList.length
        : (update?.windowCount ?? 0);
    statusPanel = {
      modeLabel: "WINDOW MODE",
      phase,
      trackingLabel:
        tracking === "live"
          ? "LIVE"
          : tracking === "coasting"
            ? "COASTING"
            : "NO HAND",
      trackingState: tracking,
      windowCount,
      noWindowsWarning: state.hasRefreshedWindows && windowCount === 0,
      fps: state.perf ? Math.round(state.perf.fps) : null,
      inferMs: state.perf ? Math.round(state.perf.inferMs) : null,
      delegate: state.perf ? state.perf.delegate : null,
    };
  }

  let hint: WindowHintRenderState | null = null;
  if (state.windowMode && state.windowModeOnAt !== null) {
    const elapsed = Math.max(0, now - state.windowModeOnAt);
    if (elapsed < HINT_DURATION_MS) {
      const fadeStart = HINT_DURATION_MS - 800;
      const alpha =
        elapsed < fadeStart ? 1 : Math.max(0, 1 - (elapsed - fadeStart) / 800);
      hint = {
        text: HINT_TEXT,
        alpha,
      };
    }
  }

  const isIdleClean =
    !isPhaseActive &&
    grabRing === null &&
    modeSwitchRing === null &&
    modeBadge === null &&
    appModeToast === null &&
    flashBadge === null &&
    statusPanel === null &&
    hint === null;

  return {
    windowMode: state.windowMode,
    phase,
    tracking,
    overlayAlpha,
    hand,
    cursor,
    hoverHint,
    switcher,
    targetFrame,
    grab,
    confirmClose,
    desktop,
    newWindowDwell,
    grabRing,
    modeSwitchRing,
    flashBadge,
    modeBadge,
    appModeToast,
    statusPanel,
    hint,
    isIdleClean,
  };
}

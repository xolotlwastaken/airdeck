import { useEffect, useRef } from "react";
import {
  EVENTS,
  type AppMode,
  type ContinuousChannelUpdate,
  type GestureEvent,
  type HudVisualState,
  type Landmarks21,
  type ModeSwitchUpdate,
  type PerfStats,
  type PointerUpdate,
  type Settings,
  type WindowCommand,
  type WindowInfo,
  type WindowUpdate,
} from "../contracts/gestures";
import {
  SETTINGS_STORAGE_KEY,
  loadSettings,
} from "../settings/settingsStore";
import { isTauriRuntime, safeListen } from "../settings/tauriBridge";
import { createDemoHandLandmarks } from "./demoLandmarks";
import {
  createSmoothingState,
  renderHudFrame,
  type HudSmoothingState,
} from "./hudRenderer";
import {
  LANDMARKS_EVENT,
  computeHudRenderFrame,
  createInitialHudState,
  reduceContinuousEvent,
  reduceGestureEvent,
  reduceHudAppModeEvent,
  reduceHudVisualEvent,
  reduceLandmarksEvent,
  reduceModeEvent,
  reducePointerEvent,
  reduceSettingsEvent,
  reduceTrackingEvent,
  type HudRenderFrame,
  type HudRuntimeState,
} from "./hudState";
import { renderWindowHudFrame } from "./windowHudRenderer";
import {
  SWIPE_PROGRESS_EVENT,
  WINDOW_COMMAND_EVENT,
  WINDOW_LIST_EVENT,
  computeWindowHudRenderFrame,
  createInitialWindowHudState,
  reduceAppModeEvent,
  reduceModeSwitchEvent,
  reduceSwipeProgressEvent,
  reduceWindowCommandEvent,
  reduceWindowListEvent,
  reduceWindowModeEvent,
  reduceWindowPerfEvent,
  reduceWindowTrackingEvent,
  reduceWindowUpdateEvent,
  type SwipeProgressPayload,
  type WindowHudRenderFrame,
  type WindowHudRuntimeState,
} from "./windowHudState";

function formatSwipeProgressSig(
  sp: { direction: "left" | "right"; progress: number; alpha: number } | null,
): string {
  return sp ? `${sp.direction}:${sp.progress.toFixed(2)}:${sp.alpha.toFixed(2)}` : "";
}

export function getWindowFrameSignature(frame: WindowHudRenderFrame): string {
  const sp = frame.statusPanel;
  const sw = frame.switcher;
  const tf = frame.targetFrame;
  const gr = frame.grab;
  const cc = frame.confirmClose;
  const dt = frame.desktop;
  const nw = frame.newWindowDwell;
  const grRing = frame.grabRing;
  return [
    frame.windowMode ? 1 : 0,
    frame.phase,
    frame.tracking,
    frame.overlayAlpha.toFixed(2),
    frame.hand ? `${frame.hand.x.toFixed(3)},${frame.hand.y.toFixed(3)}` : "",
    frame.cursor ? `${frame.cursor.x.toFixed(3)},${frame.cursor.y.toFixed(3)}` : "",
    frame.hoverHint ?? "",
    sw
      ? `${sw.selectedIndex}:${sw.flashSide ?? ""}:${sw.flashAlpha.toFixed(2)}:${formatSwipeProgressSig(sw.swipeProgress)}:${sw.items.map((it) => `${it.id}:${it.minimized ? 1 : 0}`).join(",")}`
      : "",
    tf
      ? `${tf.app}:${tf.isDragging ? 1 : 0}:${tf.bounds.x.toFixed(3)},${tf.bounds.y.toFixed(3)},${tf.bounds.w.toFixed(3)},${tf.bounds.h.toFixed(3)}`
      : "",
    gr ? `${gr.dragDx.toFixed(3)},${gr.dragDy.toFixed(3)},${gr.snapZone ?? ""}` : "",
    cc ? `${cc.progress.toFixed(2)},${cc.anchor.x.toFixed(3)},${cc.anchor.y.toFixed(3)}` : "",
    dt ? `${dt.label}:${dt.flashSide ?? ""}:${dt.flashAlpha.toFixed(2)}:${formatSwipeProgressSig(dt.swipeProgress)}` : "",
    nw ? `${nw.progress.toFixed(2)},${nw.anchor.x.toFixed(3)},${nw.anchor.y.toFixed(3)}` : "",
    grRing ? `${grRing.progress.toFixed(3)},${grRing.anchor.x.toFixed(3)},${grRing.anchor.y.toFixed(3)}` : "",
    frame.modeSwitchRing
      ? `${frame.modeSwitchRing.progress.toFixed(3)},${frame.modeSwitchRing.anchor.x.toFixed(3)},${frame.modeSwitchRing.anchor.y.toFixed(3)},${frame.modeSwitchRing.label},${frame.modeSwitchRing.alpha.toFixed(2)}`
      : "",
    frame.flashBadge ? `${frame.flashBadge.label}:${frame.flashBadge.alpha.toFixed(2)}` : "",
    frame.modeBadge ? `${frame.modeBadge.label}:${frame.modeBadge.alpha.toFixed(2)}` : "",
    frame.appModeToast ? `${frame.appModeToast.label}:${frame.appModeToast.alpha.toFixed(2)}` : "",
    sp
      ? `${sp.phase}:${sp.trackingState}:${sp.windowCount}:${sp.noWindowsWarning ? 1 : 0}:${sp.fps ?? ""}:${sp.inferMs ?? ""}:${sp.delegate ?? ""}`
      : "",
    frame.hint ? frame.hint.alpha.toFixed(2) : "",
  ].join("|");
}

export function getHudFrameSignature(frame: HudRenderFrame): string {
  const ptr = frame.pointer;
  const pwa = frame.pointerWindowAction;
  const pwaf = frame.pointerWindowActionFlash;
  const mb = frame.modeBadge;
  const v = frame.visual;
  return [
    v.visible ? 1 : 0,
    v.state,
    v.gesture ?? "",
    v.progress.toFixed(3),
    v.label ?? "",
    v.paused ? 1 : 0,
    frame.shouldRenderSkeleton ? 1 : 0,
    ptr
      ? `${ptr.x.toFixed(3)},${ptr.y.toFixed(3)},${ptr.phase},${ptr.pinch.toFixed(3)},${ptr.alpha.toFixed(2)},${ptr.dashed ? 1 : 0}`
      : "",
    pwa
      ? `${pwa.kind}:${pwa.progress.toFixed(3)}:${pwa.label}:${pwa.x.toFixed(3)},${pwa.y.toFixed(3)}`
      : "",
    pwaf
      ? `${pwaf.kind}:${pwaf.label}:${pwaf.x.toFixed(3)},${pwaf.y.toFixed(3)}:${pwaf.alpha.toFixed(2)}`
      : "",
    mb ? `${mb.label}:${mb.alpha.toFixed(2)}` : "",
  ].join("|");
}

export function HudApp() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<HudRuntimeState>(
    createInitialHudState(loadSettings().debugHud),
  );
  const handPreviewRef = useRef({ window: false, pointer: false });
  const windowStateRef = useRef<WindowHudRuntimeState>(
    createInitialWindowHudState(),
  );
  const smoothingRef = useRef<HudSmoothingState>(createSmoothingState());

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];

    const register = async () => {
      const subs = await Promise.all([
        safeListen<GestureEvent>(EVENTS.gesture, (payload) => {
          stateRef.current = reduceGestureEvent(
            stateRef.current,
            payload,
            performance.now(),
          );
        }),
        safeListen<ContinuousChannelUpdate>(EVENTS.continuous, (payload) => {
          stateRef.current = reduceContinuousEvent(
            stateRef.current,
            payload,
            performance.now(),
          );
        }),
        safeListen<{ paused: boolean }>(EVENTS.tracking, (payload) => {
          stateRef.current = reduceTrackingEvent(stateRef.current, payload);
          windowStateRef.current = reduceWindowTrackingEvent(
            windowStateRef.current,
            payload,
          );
        }),
        safeListen<Settings>(EVENTS.settings, (payload) => {
          stateRef.current = reduceSettingsEvent(stateRef.current, payload);
        }),
        safeListen<HudVisualState>(EVENTS.hud, (payload) => {
          stateRef.current = reduceHudVisualEvent(
            stateRef.current,
            payload,
            performance.now(),
          );
        }),
        safeListen<Landmarks21 | null>(LANDMARKS_EVENT, (payload) => {
          stateRef.current = reduceLandmarksEvent(stateRef.current, payload);
        }),
        safeListen<PointerUpdate>(EVENTS.pointer, (payload) => {
          stateRef.current = reducePointerEvent(
            stateRef.current,
            payload,
            performance.now(),
          );
        }),
        safeListen<{ pointer: boolean }>(EVENTS.mode, (payload) => {
          handPreviewRef.current.pointer = Boolean(payload.pointer);
          stateRef.current = {
            ...stateRef.current,
            handPreview: handPreviewRef.current.window || handPreviewRef.current.pointer,
          };
          stateRef.current = reduceModeEvent(
            stateRef.current,
            payload,
            performance.now(),
          );
        }),
        safeListen<WindowUpdate>(EVENTS.window, (payload) => {
          windowStateRef.current = reduceWindowUpdateEvent(
            windowStateRef.current,
            payload,
            performance.now(),
          );
        }),
        safeListen<{ window: boolean }>(EVENTS.windowMode, (payload) => {
          handPreviewRef.current.window = Boolean(payload.window);
          stateRef.current = {
            ...stateRef.current,
            handPreview: handPreviewRef.current.window || handPreviewRef.current.pointer,
          };
          windowStateRef.current = reduceWindowModeEvent(
            windowStateRef.current,
            payload,
            performance.now(),
          );
        }),
        safeListen<WindowInfo[]>(WINDOW_LIST_EVENT, (payload) => {
          windowStateRef.current = reduceWindowListEvent(
            windowStateRef.current,
            payload,
          );
        }),
        safeListen<WindowCommand>(WINDOW_COMMAND_EVENT, (payload) => {
          windowStateRef.current = reduceWindowCommandEvent(
            windowStateRef.current,
            payload,
            performance.now(),
          );
        }),
        safeListen<SwipeProgressPayload>(SWIPE_PROGRESS_EVENT, (payload) => {
          windowStateRef.current = reduceSwipeProgressEvent(
            windowStateRef.current,
            payload,
            performance.now(),
          );
        }),
        safeListen<PerfStats>(EVENTS.perf, (payload) => {
          windowStateRef.current = reduceWindowPerfEvent(
            windowStateRef.current,
            payload,
          );
        }),
        safeListen<ModeSwitchUpdate>(EVENTS.modeSwitch, (payload) => {
          windowStateRef.current = reduceModeSwitchEvent(
            windowStateRef.current,
            payload,
            performance.now(),
          );
        }),
        safeListen<{ mode: AppMode }>(EVENTS.appMode, (payload) => {
          stateRef.current = reduceHudAppModeEvent(stateRef.current, payload);
          windowStateRef.current = reduceAppModeEvent(
            windowStateRef.current,
            payload,
            performance.now(),
          );
        }),
      ]);

      if (!active) {
        for (const fn of subs) fn();
        return;
      }
      unlisteners.push(...subs);
    };

    void register();

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === SETTINGS_STORAGE_KEY) {
        const synced = loadSettings();
        stateRef.current = reduceSettingsEvent(stateRef.current, synced);
      }
    };
    window.addEventListener("storage", onStorage);

    // Optional browser-only demo cycle (?demo=1) for standalone visual preview
    let demoInterval: number | null = null;
    const isBrowserDemo =
      !isTauriRuntime() &&
      new URLSearchParams(window.location.search).get("demo") === "1";

    if (isBrowserDemo) {
      stateRef.current = reduceSettingsEvent(stateRef.current, {
        ...loadSettings(),
        debugHud: true,
      });
      const startDemo = performance.now();
      let lastTriggerStep = -1;

      demoInterval = window.setInterval(() => {
        const now = performance.now();
        const elapsedSec = ((now - startDemo) / 1000) % 7.5;
        stateRef.current = reduceLandmarksEvent(
          stateRef.current,
          createDemoHandLandmarks(now * 0.0022),
        );

        if (elapsedSec < 2.0) {
          lastTriggerStep = 0;
          stateRef.current = reduceGestureEvent(
            stateRef.current,
            {
              type: "OPEN_PALM",
              state: "DWELLING",
              progress: elapsedSec / 2.0,
              anchor: { x: 0.5, y: 0.48, z: 0 },
              timestamp: now,
              action: "PLAY_PAUSE",
            },
            now,
          );
        } else if (elapsedSec < 3.4) {
          if (lastTriggerStep !== 1) {
            lastTriggerStep = 1;
            stateRef.current = reduceGestureEvent(
              stateRef.current,
              {
                type: "OPEN_PALM",
                state: "TRIGGERED",
                progress: 1,
                anchor: { x: 0.5, y: 0.48, z: 0 },
                timestamp: now,
                action: "PLAY_PAUSE",
              },
              now,
            );
          }
        } else if (elapsedSec < 6.0) {
          lastTriggerStep = 2;
          const t = (elapsedSec - 3.4) / 2.6;
          const vol = 0.25 + 0.65 * (0.5 + 0.5 * Math.sin(t * Math.PI * 1.5));
          stateRef.current = reduceGestureEvent(
            stateRef.current,
            {
              type: "PINCH_VOLUME",
              state: "CONTINUOUS_ACTIVE",
              progress: 1,
              anchor: { x: 0.5, y: 0.48, z: 0 },
              timestamp: now,
            },
            now,
          );
          stateRef.current = reduceContinuousEvent(
            stateRef.current,
            {
              channel: "volume",
              value: vol,
              active: true,
              timestamp: now,
            },
            now,
          );
        } else if (lastTriggerStep !== 3) {
          lastTriggerStep = 3;
          stateRef.current = reduceContinuousEvent(
            stateRef.current,
            { channel: "volume", value: 0.5, active: false, timestamp: now },
            now,
          );
          stateRef.current = reduceGestureEvent(
            stateRef.current,
            {
              type: "MIC_MUTE",
              state: "TRIGGERED",
              progress: 1,
              anchor: { x: 0.5, y: 0.48, z: 0 },
              timestamp: now,
              action: "MIC_TOGGLE",
            },
            now,
          );
        }
      }, 33);
    }

    return () => {
      active = false;
      window.removeEventListener("storage", onStorage);
      if (demoInterval !== null) {
        window.clearInterval(demoInterval);
      }
      for (const fn of unlisteners) {
        fn();
      }
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let wasCanvasClean = false;
    let lastWindowSig = "";

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      wasCanvasClean = false;
      lastWindowSig = "";
    };

    resize();
    window.addEventListener("resize", resize);

    let rafId = 0;
    const loop = (now: number) => {
      const frame = computeHudRenderFrame(stateRef.current, now);
      const windowFrame = computeWindowHudRenderFrame(
        windowStateRef.current,
        now,
      );

      if (frame.isIdleClean && windowFrame.isIdleClean) {
        if (!wasCanvasClean) {
          ctx.clearRect(0, 0, width, height);
          wasCanvasClean = true;
          lastWindowSig = "";
        }
      } else if (frame.isIdleClean && !frame.shouldRenderSkeleton) {
        const sig = getWindowFrameSignature(windowFrame);
        if (wasCanvasClean || sig !== lastWindowSig) {
          wasCanvasClean = false;
          lastWindowSig = sig;
          renderHudFrame(ctx, width, height, frame, smoothingRef.current, now);
          renderWindowHudFrame(ctx, width, height, windowFrame);
        }
      } else {
        wasCanvasClean = false;
        lastWindowSig = "";
        renderHudFrame(ctx, width, height, frame, smoothingRef.current, now);
        renderWindowHudFrame(ctx, width, height, windowFrame);
      }

      rafId = window.requestAnimationFrame(loop);
    };

    rafId = window.requestAnimationFrame(loop);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 h-screen w-screen pointer-events-none select-none bg-transparent"
    />
  );
}

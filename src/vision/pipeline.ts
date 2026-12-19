import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";
import type { NormRect,
  ActionId,
  GestureType,
  Landmarks21,
  PerfStats,
  Point3,
} from "../contracts/gestures";
import { createVisionEventBus, type VisionEventBus } from "./eventBus";
import { createModeSwitchDetector } from "./modeSwitch";
import { LandmarkOneEuroFilter, type OneEuroConfig } from "./oneEuro";
import { createPointerEngine } from "./pointer";
import { createWindowModeEngine } from "./windowMode";
import {
  createGestureEngine,
  DEFAULT_SETTINGS,
  type GestureEngine,
  type GestureEngineConfig,
  STATE_MACHINE_THRESHOLDS,
} from "./stateMachine";

export interface VisionPipelineConfig {
  /** Local public path to MediaPipe Wasm directory (no CDN). Default: "/mediapipe/wasm". */
  wasmPath: string;
  /** Local public path to hand_landmarker.task model asset (no CDN). Default: "/models/hand_landmarker.task". */
  modelAssetPath: string;
  /** Preferred MediaPipe delegate. Falls back to "CPU" if "GPU" init fails. Default: "GPU". */
  delegate: "GPU" | "CPU";
  /** Capture width (STATE_MACHINE.md: 640). */
  width: number;
  /** Capture height (STATE_MACHINE.md: 480). */
  height: number;
  /** Minimum ms between inference calls (STATE_MACHINE.md: 33 -> ~30 FPS). */
  minFrameIntervalMs: number;
  /** Maximum hands tracked (STATE_MACHINE.md: 1). */
  numHands: number;
  /** Minimum hand confidence score (STATE_MACHINE.md: 0.6). */
  minConfidence: number;
  /** Mirror x -> 1 - x so moving right hand right = +x on screen. Default: true. */
  mirrorX: boolean;
  /** Optional One-Euro filter tuning (defaults to STATE_MACHINE.md values). */
  oneEuro?: Partial<OneEuroConfig>;
  /** Initial gesture engine config (settings, bindings, initialVolume). */
  engine?: Omit<GestureEngineConfig, "useFilter" | "oneEuro" | "settings"> & {
    settings?: GestureEngineConfig["settings"] & { pointerSmoothing?: number; swipeSensitivity?: number };
  };
}

export const DEFAULT_VISION_PIPELINE_CONFIG: Readonly<
  Omit<VisionPipelineConfig, "oneEuro" | "engine">
> = Object.freeze({
  wasmPath: "/mediapipe/wasm",
  modelAssetPath: "/models/hand_landmarker.task",
  delegate: "GPU",
  width: 640,
  height: 480,
  minFrameIntervalMs: 33,
  numHands: 1,
  minConfidence: STATE_MACHINE_THRESHOLDS.minConfidence,
  mirrorX: true,
});

export interface MediaTrackLike {
  stop(): void;
  applyConstraints?: (constraints: MediaTrackConstraints) => Promise<void>;
}

export interface MediaStreamLike {
  getTracks(): MediaTrackLike[];
}

export interface VideoElementLike {
  srcObject: unknown;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  muted: boolean;
  playsInline: boolean;
  play(): Promise<void>;
  pause(): void;
  requestVideoFrameCallback?: (
    callback: (now: number, metadata: { mediaTime?: number; presentedFrames?: number }) => void,
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
}

export interface HandLandmarkerDetection {
  landmarks: Array<Array<{ x: number; y: number; z: number }>>;
  handedness?: Array<Array<{ score: number }>>;
  handednesses?: Array<Array<{ score: number }>>;
}

export interface HandLandmarkerLike {
  detectForVideo(video: VideoElementLike, timestampMs: number): HandLandmarkerDetection;
  close(): void;
}

export interface LandmarkerInitParams {
  wasmPath: string;
  modelAssetPath: string;
  delegate: "GPU" | "CPU";
  numHands: number;
  minConfidence: number;
}

/** Injectable platform dependencies (browser defaults used when omitted). */
export interface VisionPipelineDeps {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStreamLike>;
  createLandmarker?: (params: LandmarkerInitParams) => Promise<HandLandmarkerLike>;
  createVideoElement?: () => VideoElementLike;
  createPointerEngine?: typeof createPointerEngine;
  createWindowModeEngine?: typeof createWindowModeEngine;
  requestAnimationFrame?: (cb: (timestamp: number) => void) => number;
  cancelAnimationFrame?: (id: number) => void;
  now?: () => number;
}

export interface VisionPipeline {
  readonly events: VisionEventBus;
  readonly engine: GestureEngine;
  start(): Promise<void>;
  stop(): void;
  pause(): void;
  resume(): Promise<void>;
  setPaused(paused: boolean): Promise<void>;
  isRunning(): boolean;
  isPaused(): boolean;
  setPointerMode(on: boolean): void;
  isPointerMode(): boolean;
  setWindowMode(on: boolean): void;
  isWindowMode(): boolean;
  setIdle(on: boolean): void;
  isIdle(): boolean;
  setWindowCount(n: number): void;
  /** Real window rectangles (normalized to the display) for hover hit-testing; null entries have no bounds. */
  setWindowRects(rects: Array<NormRect | null>): void;
  setTileCount(n: number): void;
  setSettings(settings: GestureEngineConfig["settings"] & { pointerSmoothing?: number; swipeSensitivity?: number }): void;
  setBindings(bindings: Partial<Record<GestureType, ActionId>>): void;
  setCurrentVolume(volume: number): void;
}

function assertLocalAssetPath(label: string, assetPath: string): void {
  const trimmed = assetPath.trim();
  if (!trimmed) {
    throw new Error(`AirDeck Vision: ${label} must be a non-empty local asset path (no CDN).`);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(trimmed);
    if (!isLocalhost) {
      throw new Error(
        `AirDeck Vision: ${label} ("${trimmed}") points to a remote host. Only local on-device assets are allowed.`,
      );
    }
  }
}

async function createDefaultHandLandmarker(
  params: LandmarkerInitParams,
): Promise<HandLandmarkerLike> {
  assertLocalAssetPath("wasmPath", params.wasmPath);
  assertLocalAssetPath("modelAssetPath", params.modelAssetPath);

  // Explicit local basePath guarantees FilesetResolver NEVER falls back to MediaPipe CDN
  const fileset = await FilesetResolver.forVisionTasks(params.wasmPath);

  const buildOptions = (delegate: "GPU" | "CPU") => ({
    baseOptions: {
      modelAssetPath: params.modelAssetPath,
      delegate,
    },
    // MediaPipe Web SDK uses runningMode: "VIDEO" with detectForVideo() for live webcam streams
    runningMode: "VIDEO" as const,
    numHands: params.numHands,
    minHandDetectionConfidence: params.minConfidence,
    minHandPresenceConfidence: params.minConfidence,
    minTrackingConfidence: params.minConfidence,
  });

  let instance: HandLandmarker;
  instance = await HandLandmarker.createFromOptions(fileset, buildOptions(params.delegate));

  return {
    detectForVideo(video: VideoElementLike, timestampMs: number): HandLandmarkerDetection {
      return instance.detectForVideo(video as unknown as HTMLVideoElement, timestampMs);
    },
    close(): void {
      instance.close();
    },
  };
}

function defaultGetUserMedia(constraints: MediaStreamConstraints): Promise<MediaStreamLike> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return Promise.reject(new Error("navigator.mediaDevices.getUserMedia is not available."));
  }
  return navigator.mediaDevices.getUserMedia(constraints);
}

function defaultCreateVideoElement(): VideoElementLike {
  if (typeof document === "undefined") {
    throw new Error("document is not available to create a hidden <video> capture element.");
  }
  const el = document.createElement("video");
  el.muted = true;
  el.playsInline = true;
  return el;
}

function createLandmarkBuffer(count = 21): Point3[] {
  const buf: Point3[] = new Array(count);
  for (let i = 0; i < count; i++) {
    buf[i] = { x: 0, y: 0, z: 0 };
  }
  return buf;
}

function extractMirroredLandmarksInto(
  raw: Array<{ x: number; y: number; z: number }>,
  mirrorX: boolean,
  out: Point3[],
): Landmarks21 {
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    const dst = out[i];
    dst.x = mirrorX ? 1 - p.x : p.x;
    dst.y = p.y;
    dst.z = p.z;
  }
  return out;
}

const POINTER_MIN_CONFIDENCE = 0.35;
const WINDOW_MIN_CONFIDENCE = 0.3;
const GESTURE_LANDMARKER_MIN_CONFIDENCE = 0.5;
const IDLE_FRAME_INTERVAL_MS = 100;
const PERF_EMIT_INTERVAL_MS = 1000;
const MODE_SWITCH_EMIT_INTERVAL_MS = 1000 / 30;

/**
 * Creates the live webcam + MediaPipe HandLandmarker + One-Euro + GestureStateMachine pipeline.
 */
export function createVisionPipeline(
  userConfig: Partial<VisionPipelineConfig> = {},
  deps: VisionPipelineDeps = {},
): VisionPipeline {
  const config: VisionPipelineConfig = {
    ...DEFAULT_VISION_PIPELINE_CONFIG,
    ...userConfig,
  };

  const getUserMedia = deps.getUserMedia ?? defaultGetUserMedia;
  const createLandmarker = deps.createLandmarker ?? createDefaultHandLandmarker;
  const createVideoElement = deps.createVideoElement ?? defaultCreateVideoElement;
  const createPtrEngine = deps.createPointerEngine ?? createPointerEngine;
  const createWmEngine = deps.createWindowModeEngine ?? createWindowModeEngine;
  const raf =
    deps.requestAnimationFrame ??
    ((cb: (ts: number) => void) => globalThis.requestAnimationFrame(cb));
  const cancelRaf =
    deps.cancelAnimationFrame ?? ((id: number) => globalThis.cancelAnimationFrame(id));
  const nowFn = deps.now ?? (() => globalThis.performance.now());

  const events = createVisionEventBus();
  const filter = new LandmarkOneEuroFilter(config.oneEuro);
  const engine = createGestureEngine({
    ...config.engine,
    useFilter: false,
  });
  const initialSmoothing = config.engine?.settings?.pointerSmoothing;
  const pointerEngine = createPtrEngine({
    minConfidence: POINTER_MIN_CONFIDENCE,
    ...(initialSmoothing !== undefined ? { smoothing: initialSmoothing } : {}),
  });
  const windowModeEngine = createWmEngine();
  const modeSwitchDetector = createModeSwitchDetector();

  let stream: MediaStreamLike | null = null;
  let video: VideoElementLike | null = null;
  let landmarker: HandLandmarkerLike | null = null;
  let landmarkerConfidence: number | null = null;
  let landmarkerToken = 0;
  let rafId: number | null = null;
  let vfcId: number | null = null;
  let vfcVideo: VideoElementLike | null = null;
  let loopToken = 0;
  let running = false;
  let paused = false;
  let pointerMode = false;
  let pointerButtonDown = false;
  let windowMode = false;
  let idle = false;
  let lastSwipeDir: "left" | "right" | null = null;
  let lastSwipeProgress = 0;
  let windowDragActive = false;
  let savedEnabled: Record<GestureType, boolean> = {
    ...DEFAULT_SETTINGS.enabled,
    ...config.engine?.settings?.enabled,
  };
  let debugHud = config.engine?.settings?.debugHud ?? DEFAULT_SETTINGS.debugHud;
  let sessionToken = 0;
  let lastInferenceMs = Number.NEGATIVE_INFINITY;
  let lastVideoTimestampMs = -1;
  let lastPresentedFrames = -1;
  let detectInFlight = false;
  let activeDelegate: "GPU" | "CPU" = config.delegate;
  let preferredDelegate: "GPU" | "CPU" = config.delegate;
  let perfWindowStartMs: number | null = null;
  let perfFrameCount = 0;
  let perfInferMsSum = 0;
  let lastHandFound = false;
  let lastModeSwitchEmitMs = Number.NEGATIVE_INFINITY;
  let modeSwitchActive = false;
  let enginesSuppressed = false;
  const mirroredBuffer = createLandmarkBuffer(21);

  function resetModeSwitch(): void {
    modeSwitchDetector.reset();
    lastModeSwitchEmitMs = Number.NEGATIVE_INFINITY;
    modeSwitchActive = false;
    enginesSuppressed = false;
  }

  function resetEnginesForSuppression(): void {
    filter.reset();
    engine.reset();
    releasePointerButtonIfDown();
    pointerEngine.reset();
    releaseWindowDragIfActive();
    windowModeEngine.reset();
    lastSwipeDir = null;
    lastSwipeProgress = 0;
  }

  function resetPerfWindow(): void {
    perfWindowStartMs = null;
    perfFrameCount = 0;
    perfInferMsSum = 0;
    lastHandFound = false;
  }

  function currentMode(): PerfStats["mode"] {
    if (idle) return "idle" as PerfStats["mode"];
    if (windowMode) return "window";
    if (pointerMode) return "pointer";
    return "gesture";
  }

  function applyPointerModeSettings(on: boolean): void {
    if (on) {
      engine.setSettings({
        enabled: {
          OPEN_PALM: false,
          SWIPE_LEFT: false,
          SWIPE_RIGHT: false,
          PINCH_VOLUME: false,
          MIC_MUTE: false,
          PEACE_SCROLL: savedEnabled.PEACE_SCROLL,
        },
      });
    } else {
      engine.setSettings({
        enabled: { ...savedEnabled },
      });
    }
  }

  function releasePointerButtonIfDown(): void {
    if (pointerButtonDown) {
      pointerButtonDown = false;
      events.emit("pointerCommand", { type: "button", button: "left", action: "up" });
    }
  }

  function releaseWindowDragIfActive(): void {
    if (windowDragActive) {
      windowDragActive = false;
      events.emit("windowCommand", { type: "drag_end", snap: null });
    }
  }

  function isHighRateMode(): boolean {
    return !idle && (pointerMode || windowMode);
  }

  function getTargetLandmarkerConfidence(): number {
    if (idle) return GESTURE_LANDMARKER_MIN_CONFIDENCE;
    if (pointerMode) return POINTER_MIN_CONFIDENCE;
    if (windowMode) return WINDOW_MIN_CONFIDENCE;
    return GESTURE_LANDMARKER_MIN_CONFIDENCE;
  }

  async function ensureLandmarkerForCurrentMode(expectedSessionToken: number): Promise<void> {
    const targetConfidence = getTargetLandmarkerConfidence();
    if (landmarker !== null && landmarkerConfidence === targetConfidence) {
      // Supersede any in-flight landmarker creation from an earlier mode toggle
      landmarkerToken += 1;
      return;
    }
    const gen = ++landmarkerToken;
    let usedDelegate: "GPU" | "CPU" = preferredDelegate;
    let created: HandLandmarkerLike;
    try {
      created = await createLandmarker({
        wasmPath: config.wasmPath,
        modelAssetPath: config.modelAssetPath,
        delegate: usedDelegate,
        numHands: config.numHands,
        minConfidence: targetConfidence,
      });
    } catch (err) {
      if (usedDelegate === "GPU") {
        usedDelegate = "CPU";
        preferredDelegate = "CPU";
        created = await createLandmarker({
          wasmPath: config.wasmPath,
          modelAssetPath: config.modelAssetPath,
          delegate: "CPU",
          numHands: config.numHands,
          minConfidence: targetConfidence,
        });
      } else {
        throw err;
      }
    }
    if (expectedSessionToken !== sessionToken || !running || gen !== landmarkerToken) {
      created.close();
      return;
    }
    const prev = landmarker;
    landmarker = created;
    landmarkerConfidence = targetConfidence;
    activeDelegate = usedDelegate;
    if (prev !== null) {
      prev.close();
    }
  }

  async function applyCameraConstraintsForMode(on: boolean): Promise<void> {
    if (stream === null) return;
    const tracks = stream.getTracks();
    const baseConstraints: MediaTrackConstraints = {
      width: { ideal: config.width },
      height: { ideal: config.height },
    };
    const targetConstraints: MediaTrackConstraints = on
      ? { ...baseConstraints, frameRate: { ideal: 60, min: 30 } }
      : baseConstraints;

    for (const track of tracks) {
      if (typeof track.applyConstraints !== "function") continue;
      try {
        await track.applyConstraints(targetConstraints);
      } catch {
        if (on) {
          try {
            await track.applyConstraints({ ...baseConstraints, frameRate: { ideal: 60 } });
          } catch {
            // Fall back gracefully on hardware/browser constraint rejection
          }
        }
      }
    }
  }

  function reconcileRunningMode(): void {
    if (!running) return;
    void applyCameraConstraintsForMode(isHighRateMode());
    if (landmarker !== null) {
      void ensureLandmarkerForCurrentMode(sessionToken).catch((err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        events.emit("error", { error });
      });
    }
    if (!paused && video !== null) {
      cancelScheduledLoop();
      scheduleLoop();
    }
  }

  function setPointerMode(on: boolean): void {
    if (on === pointerMode && !(on && idle)) return;
    if (on) {
      idle = false;
    }
    if (on && windowMode) {
      windowMode = false;
      releaseWindowDragIfActive();
      windowModeEngine.reset();
    }
    pointerMode = on;
    pointerEngine.reset();
    engine.reset();
    if (on) {
      applyPointerModeSettings(true);
    } else {
      releasePointerButtonIfDown();
      applyPointerModeSettings(false);
    }
    reconcileRunningMode();
  }

  function setWindowMode(on: boolean): void {
    if (on === windowMode && !(on && idle)) return;
    if (on) {
      idle = false;
    }
    if (on && pointerMode) {
      pointerMode = false;
      pointerEngine.reset();
      releasePointerButtonIfDown();
      applyPointerModeSettings(false);
    }
    windowMode = on;
    windowModeEngine.reset();
    engine.reset();
    filter.reset();
    if (!on) {
      releaseWindowDragIfActive();
    }
    reconcileRunningMode();
  }

  function setIdle(on: boolean): void {
    if (on === idle) return;
    idle = on;
    if (on) {
      if (pointerMode) {
        pointerMode = false;
        pointerEngine.reset();
        releasePointerButtonIfDown();
        applyPointerModeSettings(false);
      }
      if (windowMode) {
        windowMode = false;
        releaseWindowDragIfActive();
        windowModeEngine.reset();
      }
    } else {
      lastInferenceMs = Number.NEGATIVE_INFINITY;
    }
    filter.reset();
    engine.reset();
    pointerEngine.reset();
    windowModeEngine.reset();
    lastSwipeDir = null;
    lastSwipeProgress = 0;
    reconcileRunningMode();
  }

  function setSettings(
    settings: GestureEngineConfig["settings"] & { pointerSmoothing?: number; swipeSensitivity?: number },
  ): void {
    if (!settings) return;
    if (settings.pointerSmoothing !== undefined) {
      pointerEngine.setSmoothing(settings.pointerSmoothing);
    }
    if (settings.swipeSensitivity !== undefined) {
      windowModeEngine.setSwipeSensitivity?.(settings.swipeSensitivity);
    }
    if (settings.debugHud !== undefined) {
      debugHud = settings.debugHud;
    }
    if (settings.enabled) {
      savedEnabled = { ...savedEnabled, ...settings.enabled };
    }
    if (pointerMode) {
      engine.setSettings({
        ...settings,
        enabled: {
          OPEN_PALM: false,
          SWIPE_LEFT: false,
          SWIPE_RIGHT: false,
          PINCH_VOLUME: false,
          MIC_MUTE: false,
          PEACE_SCROLL: savedEnabled.PEACE_SCROLL,
        },
      });
    } else {
      engine.setSettings(settings);
    }
  }

  function cancelScheduledLoop(): void {
    loopToken += 1;
    if (rafId !== null) {
      cancelRaf(rafId);
      rafId = null;
    }
    if (vfcId !== null) {
      vfcVideo?.cancelVideoFrameCallback?.(vfcId);
      vfcId = null;
      vfcVideo = null;
    }
  }

  function stopCameraTracks(): void {
    cancelScheduledLoop();
    if (stream !== null) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      stream = null;
    }
    if (video !== null) {
      video.pause();
      video.srcObject = null;
      video = null;
    }
    lastInferenceMs = Number.NEGATIVE_INFINITY;
    lastPresentedFrames = -1;
    detectInFlight = false;
    resetPerfWindow();
  }

  async function getUserMediaWithFallback(): Promise<MediaStreamLike> {
    const baseVideo: MediaTrackConstraints = {
      width: { ideal: config.width },
      height: { ideal: config.height },
      facingMode: "user",
    };
    if (!isHighRateMode()) {
      return getUserMedia({ video: baseVideo, audio: false });
    }
    try {
      return await getUserMedia({
        video: {
          ...baseVideo,
          frameRate: { ideal: 60, min: 30 },
        },
        audio: false,
      });
    } catch {
      return getUserMedia({ video: baseVideo, audio: false });
    }
  }

  async function acquireCamera(expectedToken: number): Promise<boolean> {
    const acquiredStream = await getUserMediaWithFallback();

    // Guard against stop() or pause() called while getUserMedia was pending
    if (expectedToken !== sessionToken || !running || paused) {
      for (const track of acquiredStream.getTracks()) {
        track.stop();
      }
      return false;
    }

    const videoEl = createVideoElement();
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.srcObject = acquiredStream;
    await videoEl.play();

    if (expectedToken !== sessionToken || !running || paused) {
      videoEl.pause();
      videoEl.srcObject = null;
      for (const track of acquiredStream.getTracks()) {
        track.stop();
      }
      return false;
    }

    stream = acquiredStream;
    video = videoEl;
    return true;
  }

  function scheduleLoop(): void {
    if (!running || paused || video === null || rafId !== null || vfcId !== null) return;
    const token = loopToken;
    const rVfc = video.requestVideoFrameCallback;
    if (isHighRateMode() && typeof rVfc === "function") {
      vfcVideo = video;
      vfcId = rVfc.call(video, (_now, metadata) => {
        if (token !== loopToken) return;
        vfcId = null;
        vfcVideo = null;
        if (detectInFlight) {
          scheduleLoop();
          return;
        }
        const presented = metadata?.presentedFrames;
        if (presented !== undefined) {
          if (presented === lastPresentedFrames) {
            scheduleLoop();
            return;
          }
          lastPresentedFrames = presented;
        }
        onAnimationFrame();
      });
    } else {
      rafId = raf(() => {
        if (token !== loopToken) return;
        rafId = null;
        if (detectInFlight) {
          scheduleLoop();
          return;
        }
        onAnimationFrame();
      });
    }
  }

  function onAnimationFrame(): void {
    if (!running || paused || video === null || landmarker === null) {
      return;
    }
    if (detectInFlight) {
      scheduleLoop();
      return;
    }

    const nowMs = nowFn();
    // In pointer or window mode, drop the 33 ms throttle and process every available video frame.
    // Idle mode throttles to at most 10 fps (100 ms); gesture mode keeps the 33 ms throttle.
    const minIntervalMs = idle ? IDLE_FRAME_INTERVAL_MS : config.minFrameIntervalMs;
    const frameIntervalReady =
      isHighRateMode() || nowMs - lastInferenceMs >= minIntervalMs;
    if (frameIntervalReady && video.readyState >= 2) {
      lastInferenceMs = nowMs;
      const mpTs = nowMs > lastVideoTimestampMs ? nowMs : lastVideoTimestampMs + 1;
      lastVideoTimestampMs = mpTs;

      detectInFlight = true;
      try {
        const inferStart = nowFn();
        const result = landmarker.detectForVideo(video, mpTs);
        const inferEnd = nowFn();

        const rawHand = result.landmarks?.[0];
        const handednessList = result.handedness ?? result.handednesses;
        const confidence = handednessList?.[0]?.[0]?.score;

        const effectiveMinConfidence = idle
          ? config.minConfidence
          : pointerMode
            ? POINTER_MIN_CONFIDENCE
            : windowMode
              ? WINDOW_MIN_CONFIDENCE
              : config.minConfidence;

        const hasValidHand =
          rawHand !== undefined &&
          rawHand.length === 21 &&
          (confidence === undefined || confidence >= effectiveMinConfidence);

        lastHandFound = hasValidHand;
        if (perfWindowStartMs === null) {
          perfWindowStartMs = nowMs;
        }
        perfFrameCount += 1;
        perfInferMsSum += Math.max(0, inferEnd - inferStart);
        const elapsedMs = nowMs - perfWindowStartMs;
        if (elapsedMs >= PERF_EMIT_INTERVAL_MS && perfFrameCount > 0) {
          const fps = Math.round((perfFrameCount / (elapsedMs / 1000)) * 10) / 10;
          const inferMs = Math.round((perfInferMsSum / perfFrameCount) * 10) / 10;
          events.emit("perf", {
            fps,
            inferMs,
            delegate: activeDelegate,
            handFound: lastHandFound,
            mode: currentMode(),
          });
          perfWindowStartMs = nowMs;
          perfFrameCount = 0;
          perfInferMsSum = 0;
        }

        const mirrored = hasValidHand
          ? extractMirroredLandmarksInto(rawHand, config.mirrorX, mirroredBuffer)
          : null;

        const modeSwitchResult = modeSwitchDetector.process(mirrored, nowMs);
        if (modeSwitchResult.fired) {
          events.emit("modeSwitch", modeSwitchResult);
          lastModeSwitchEmitMs = nowMs;
          modeSwitchActive = true;
        } else if (modeSwitchResult.progress > 0) {
          if (nowMs - lastModeSwitchEmitMs >= MODE_SWITCH_EMIT_INTERVAL_MS) {
            events.emit("modeSwitch", modeSwitchResult);
            lastModeSwitchEmitMs = nowMs;
            modeSwitchActive = true;
          }
        } else if (modeSwitchActive) {
          events.emit("modeSwitch", modeSwitchResult);
          modeSwitchActive = false;
        }

        if (idle) {
          // Idle mode: only ModeSwitchDetector runs; engines stay quiescent and no events/commands emit.
        } else if (modeSwitchResult.progress > 0 || modeSwitchResult.fired) {
          if (!enginesSuppressed) {
            enginesSuppressed = true;
            resetEnginesForSuppression();
          }
        } else {
          enginesSuppressed = false;
          if (windowMode) {
            const wmResult = windowModeEngine.process(mirrored, nowMs);
            if (wmResult.update !== null) {
              events.emit("window", wmResult.update);
            }
            {
              const sp = windowModeEngine.getSwipeProgress?.();
              if (sp) {
                const changed =
                  sp.direction !== lastSwipeDir || Math.abs(sp.progress - lastSwipeProgress) >= 0.03;
                if (changed) {
                  lastSwipeDir = sp.direction;
                  lastSwipeProgress = sp.progress;
                  events.emit("swipeProgress", sp);
                }
              }
            }
            // Hand preview: window mode must also publish landmarks (previously only gesture/pointer mode did).
            if (debugHud || events.listenerCount("frame") > 0) {
              events.emit("frame", {
                landmarks: mirrored,
                pose: null,
                state: "IDLE",
                timestamp: nowMs,
              });
            }
            for (const cmd of wmResult.commands) {
              if (cmd.type === "drag_begin") {
                windowDragActive = true;
              } else if (cmd.type === "drag_end") {
                windowDragActive = false;
              }
              events.emit("windowCommand", cmd);
            }
          } else {
            if (pointerMode) {
              const pointerResult = pointerEngine.process(
                mirrored,
                nowMs,
                confidence !== undefined ? { confidence } : undefined,
              );
              if (pointerResult.update !== null) {
                events.emit("pointer", pointerResult.update);
              }
              for (const cmd of pointerResult.commands) {
                if (cmd.type === "button" && cmd.button === "left") {
                  pointerButtonDown = cmd.action === "down";
                }
                events.emit("pointerCommand", cmd);
              }
            }
            const smoothed = filter.filter(mirrored, nowMs);
            const processed = engine.process(
              smoothed,
              nowMs,
              confidence !== undefined ? { confidence } : undefined,
            );

            for (const gestureEvent of processed.gestures) {
              events.emit("gesture", gestureEvent);
            }
            for (const channelUpdate of processed.continuous) {
              events.emit("continuous", channelUpdate);
            }
            if (debugHud || events.listenerCount("frame") > 0) {
              events.emit("frame", {
                landmarks: processed.landmarks,
                pose: processed.detectedPose,
                state: processed.state,
                timestamp: nowMs,
              });
            }
          }
        }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        events.emit("error", { error });
      } finally {
        detectInFlight = false;
      }
    }

    scheduleLoop();
  }

  async function start(): Promise<void> {
    if (running) return;
    running = true;
    paused = false;
    const token = ++sessionToken;

    try {
      await ensureLandmarkerForCurrentMode(token);
      if (token !== sessionToken || !running) return;

      const cameraReady = await acquireCamera(token);
      if (!cameraReady) return;

      // If pointer mode toggled while camera acquisition was pending, reconcile landmarker
      await ensureLandmarkerForCurrentMode(token);
      if (token !== sessionToken || !running) return;

      filter.reset();
      engine.reset();
      pointerEngine.reset();
      pointerButtonDown = false;
      windowModeEngine.reset();
      windowDragActive = false;
      resetModeSwitch();
      scheduleLoop();
    } catch (err) {
      if (token === sessionToken) {
        stop();
      }
      throw err;
    }
  }

  function stop(): void {
    sessionToken += 1;
    landmarkerToken += 1;
    running = false;
    paused = false;
    stopCameraTracks();
    if (landmarker !== null) {
      landmarker.close();
      landmarker = null;
    }
    landmarkerConfidence = null;
    filter.reset();
    engine.reset();
    releasePointerButtonIfDown();
    pointerEngine.reset();
    releaseWindowDragIfActive();
    windowModeEngine.reset();
    resetModeSwitch();
  }

  function pause(): void {
    if (!running || paused) return;
    sessionToken += 1;
    paused = true;
    // STATE_MACHINE.md rule 5: Paused (kill switch) -> camera stream stopped, tracks .stop(), no events.
    stopCameraTracks();
    filter.reset();
    engine.reset();
    releasePointerButtonIfDown();
    pointerEngine.reset();
    releaseWindowDragIfActive();
    windowModeEngine.reset();
    resetModeSwitch();
    events.emit("pause", { paused: true });
  }

  async function resume(): Promise<void> {
    if (!running || !paused) return;
    const token = ++sessionToken;
    paused = false;

    const cameraReady = await acquireCamera(token);
    if (!cameraReady) return;

    filter.reset();
    engine.reset();
    pointerEngine.reset();
    windowModeEngine.reset();
    resetModeSwitch();
    events.emit("pause", { paused: false });
    scheduleLoop();
  }

  async function setPaused(nextPaused: boolean): Promise<void> {
    if (nextPaused) {
      pause();
    } else {
      await resume();
    }
  }

  return {
    events,
    engine,
    start,
    stop,
    pause,
    resume,
    setPaused,
    isRunning: () => running,
    isPaused: () => paused,
    setPointerMode,
    isPointerMode: () => pointerMode,
    setWindowMode,
    isWindowMode: () => windowMode,
    setIdle,
    isIdle: () => idle,
    setWindowCount: (n: number) => windowModeEngine.setWindowCount(n),
    setWindowRects: (rects: Array<NormRect | null>) => windowModeEngine.setWindowRects?.(rects),
    setTileCount: (n: number) => windowModeEngine.setTileCount(n),
    setSettings,
    setBindings: (bindings) => engine.setBindings(bindings),
    setCurrentVolume: (volume) => engine.setCurrentVolume(volume),
  };
}

/**
 * Framework-agnostic pause/resume hook that binds an external kill-switch
 * source (e.g., Tauri's `airdeck://tracking` event) to `pipeline.pause()` / `pipeline.resume()`.
 */
export function bindPauseHook(
  pipeline: Pick<VisionPipeline, "pause" | "resume">,
  subscribe: (onPauseChange: (paused: boolean) => void) => () => void,
): () => void {
  return subscribe((nextPaused) => {
    if (nextPaused) {
      pipeline.pause();
    } else {
      void pipeline.resume();
    }
  });
}

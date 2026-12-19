import { useCallback, useEffect, useRef, useState } from "react";
import {
  EVENTS,
  type ActiveApp,
  type ActionId,
  type AppMode,
  type GestureType,
  type PerfStats,
  type PermissionStatus,
  type ProfileId,
  type Settings,
} from "../contracts/gestures";
import { createDemoHandLandmarks } from "../hud/demoLandmarks";
import { LANDMARKS_EVENT } from "../hud/hudState";
import {
  DEFAULT_DWELL_SCALE,
  DEFAULT_POINTER_SMOOTHING,
  DEFAULT_SWIPE_SENSITIVITY,
  GESTURE_METADATA,
  MAX_DWELL_SCALE,
  MAX_POINTER_SMOOTHING,
  MAX_SWIPE_SENSITIVITY,
  MIN_DWELL_SCALE,
  MIN_POINTER_SMOOTHING,
  MIN_SWIPE_SENSITIVITY,
  clampDwellScale,
  clampPointerSmoothing,
  clampSwipeSensitivity,
  effectiveDwellMs,
  isGestureAvailableInPointerMode,
  loadSettings,
  sanitizeSettings,
  saveSettings,
} from "./settingsStore";
import {
  isTauriRuntime,
  safeEmit,
  safeInvoke,
  safeListen,
} from "./tauriBridge";

const PROFILE_META: Record<
  ProfileId,
  { label: string; badgeClass: string; summary: string }
> = {
  presenter: {
    label: "Presenter",
    badgeClass: "bg-amber-500/15 text-amber-300 border-amber-400/40",
    summary: "Swipe slides · Palm pause · Pinch volume",
  },
  media: {
    label: "Media",
    badgeClass: "bg-cyan-500/15 text-cyan-300 border-cyan-400/40",
    summary: "Palm play/pause · Swipe ±10s · Pinch volume",
  },
  reading: {
    label: "Reading",
    badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-400/40",
    summary: "Peace smooth scroll · Pinch volume · Mic mute",
  },
  default: {
    label: "Default",
    badgeClass: "bg-slate-500/15 text-slate-300 border-slate-400/35",
    summary: "Universal media, scroll & mic controls",
  },
};

function cameraStatusLabel(state: PermissionStatus["camera"]): {
  text: string;
  granted: boolean;
  toneClass: string;
} {
  switch (state) {
    case "granted":
      return {
        text: "Granted",
        granted: true,
        toneClass: "bg-emerald-500/15 text-emerald-300 border-emerald-400/40",
      };
    case "denied":
      return {
        text: "Denied",
        granted: false,
        toneClass: "bg-rose-500/15 text-rose-300 border-rose-400/40",
      };
    case "undetermined":
      return {
        text: "Not Set",
        granted: false,
        toneClass: "bg-amber-500/15 text-amber-300 border-amber-400/40",
      };
  }
}

function Switch({
  checked,
  onChange,
  label,
  accent = "cyan",
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  accent?: "cyan" | "amber";
}) {
  const activeBg =
    accent === "amber"
      ? "bg-amber-500 shadow-[0_0_12px_rgba(245,158,11,0.5)]"
      : "bg-cyan-500 shadow-[0_0_12px_rgba(34,211,238,0.5)]";

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-200 ${
        checked
          ? `${activeBg} border-transparent`
          : "bg-slate-800/90 border-slate-700"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform duration-200 ${
          checked ? "translate-x-4.5" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

export interface AppModeOption {
  mode: AppMode;
  label: string;
  help: string;
}

export const APP_MODE_OPTIONS: readonly AppModeOption[] = [
  {
    mode: "off",
    label: "Off",
    help: "everything disabled and the camera is released",
  },
  {
    mode: "idle",
    label: "Idle",
    help: "Camera on, but only the shaka switch gesture is active - nothing else reacts.",
  },
  {
    mode: "normal",
    label: "Normal",
    help: "hand-gesture shortcuts (media, volume, etc.)",
  },
  {
    mode: "window",
    label: "Window",
    help: "switch, grab, minimise and open windows",
  },
  {
    mode: "cursor",
    label: "Cursor",
    help: "experimental, hand moves the mouse",
  },
];

export function flagsFromAppMode(mode: AppMode): {
  paused: boolean;
  windowMode: boolean;
  pointerMode: boolean;
} {
  return {
    paused: mode === "off",
    windowMode: mode === "window",
    pointerMode: mode === "cursor",
  };
}

export function formatPerfStatus(perf: PerfStats | null): string {
  if (!perf) {
    return "Open the HUD overlay for live stats";
  }
  const hand = perf.handFound ? "hand" : "no hand";
  return `${Math.round(perf.fps)} fps · ${Math.round(perf.inferMs)} ms (${perf.delegate}) · ${hand} · ${perf.mode}`;
}

export function SettingsApp() {
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [permissions, setPermissions] = useState<PermissionStatus>({
    camera: "undetermined",
    accessibility: false,
  });
  const [checkingPerms, setCheckingPerms] = useState(false);
  const [wizardExpanded, setWizardExpanded] = useState(true);
  const [activeApp, setActiveApp] = useState<ActiveApp>({
    name: "Detecting…",
    bundleId: "",
    profile: "default",
  });
  const [appMode, setAppMode] = useState<AppMode>("normal");
  const { paused, windowMode, pointerMode } = flagsFromAppMode(appMode);
  const [perfStats, setPerfStats] = useState<PerfStats | null>(null);
  const [demoNotice, setDemoNotice] = useState<string | null>(null);

  const demoTimersRef = useRef<number[]>([]);
  const browserMock = !isTauriRuntime();

  const clearDemoTimers = useCallback(() => {
    for (const id of demoTimersRef.current) {
      window.clearTimeout(id);
    }
    demoTimersRef.current = [];
  }, []);

  const updateAndBroadcastSettings = useCallback((updater: (prev: Settings) => Settings) => {
    setSettings((prev) => {
      const next = saveSettings(updater(prev));
      void safeEmit(EVENTS.settings, next);
      return next;
    });
  }, []);

  const refreshPermissions = useCallback(async () => {
    setCheckingPerms(true);
    try {
      const status = await safeInvoke("get_permission_status");
      setPermissions(status);
      if (status.camera === "granted" && status.accessibility) {
        setWizardExpanded(false);
      } else {
        setWizardExpanded(true);
      }
    } finally {
      setCheckingPerms(false);
    }
  }, []);

  useEffect(() => {
    // Sync persisted settings to HUD/vision on startup
    void safeEmit(EVENTS.settings, loadSettings());
    void refreshPermissions();

    void safeInvoke("get_active_app").then((app) => {
      setActiveApp(app);
    });

    void safeInvoke("get_app_mode").then((mode) => {
      setAppMode(mode);
    });

    let active = true;
    const unlisteners: Array<() => void> = [];

    const subscribe = async () => {
      const subs = await Promise.all([
        safeListen<{ profile: ProfileId; app: string }>(
          EVENTS.profile,
          (payload) => {
            setActiveApp((prev) => ({
              name: payload.app || prev.name,
              bundleId: prev.bundleId,
              profile: payload.profile,
            }));
          },
        ),
        safeListen<{ mode: AppMode }>(EVENTS.appMode, (payload) => {
          setAppMode(payload.mode);
        }),
        safeListen<PerfStats>(EVENTS.perf, (payload) => {
          setPerfStats(payload);
        }),
        safeListen<Settings>(EVENTS.settings, (payload) => {
          const clean = sanitizeSettings(payload);
          setSettings((prev) => {
            if (JSON.stringify(prev) === JSON.stringify(clean)) {
              return prev;
            }
            saveSettings(clean);
            return clean;
          });
        }),
      ]);

      if (!active) {
        for (const fn of subs) fn();
        return;
      }
      unlisteners.push(...subs);
    };

    void subscribe();

    const onFocus = () => {
      void refreshPermissions();
    };
    window.addEventListener("focus", onFocus);

    return () => {
      active = false;
      clearDemoTimers();
      window.removeEventListener("focus", onFocus);
      for (const fn of unlisteners) fn();
    };
  }, [clearDemoTimers, refreshPermissions]);

  const handleOpenPermission = async (kind: "camera" | "accessibility") => {
    await safeInvoke("open_permission_settings", { kind });
    await refreshPermissions();
  };

  const handleSelectAppMode = async (mode: AppMode) => {
    setAppMode(mode);
    await safeInvoke("set_app_mode", { mode });
  };

  const handleToggleTracking = async () => {
    await handleSelectAppMode(paused ? "normal" : "off");
  };

  const handleToggleWindowMode = async (next: boolean) => {
    await handleSelectAppMode(next ? "window" : "normal");
  };

  const handleTogglePointerMode = async (next: boolean) => {
    await handleSelectAppMode(next ? "cursor" : "normal");
  };

  const handleToggleGesture = (gesture: GestureType, enabled: boolean) => {
    updateAndBroadcastSettings((prev) => ({
      ...prev,
      enabled: {
        ...prev.enabled,
        [gesture]: enabled,
      },
    }));
  };

  const handleDwellScaleChange = (value: number) => {
    const clamped = clampDwellScale(value);
    updateAndBroadcastSettings((prev) => ({
      ...prev,
      dwellScale: clamped,
    }));
  };

  const handlePointerSmoothingChange = (value: number) => {
    const clamped = clampPointerSmoothing(value);
    updateAndBroadcastSettings((prev) => ({
      ...prev,
      pointerSmoothing: clamped,
    }));
  };

  const handleSwipeSensitivityChange = (value: number) => {
    const clamped = clampSwipeSensitivity(value);
    updateAndBroadcastSettings((prev) => ({
      ...prev,
      swipeSensitivity: clamped,
    }));
  };

  const handleToggleDebugHud = (debugHud: boolean) => {
    updateAndBroadcastSettings((prev) => ({
      ...prev,
      debugHud,
    }));
    if (debugHud) {
      void safeEmit(LANDMARKS_EVENT, createDemoHandLandmarks(0));
    } else {
      void safeEmit(LANDMARKS_EVENT, null);
    }
  };

  const showTempNotice = (msg: string) => {
    setDemoNotice(msg);
    const id = window.setTimeout(() => setDemoNotice(null), 1800);
    demoTimersRef.current.push(id);
  };

  const runDemoDwellAndTrigger = (
    type: GestureType,
    action: ActionId,
    label: string,
  ) => {
    clearDemoTimers();
    if (paused) {
      void handleSelectAppMode("normal");
    }
    showTempNotice(`Emitted ${label} sequence`);

    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      const id = window.setTimeout(() => {
        void safeEmit(EVENTS.gesture, {
          type,
          state: "DWELLING" as const,
          progress: i / steps,
          anchor: { x: 0.5, y: 0.48, z: 0 },
          timestamp: performance.now(),
          action,
        });
      }, i * 45);
      demoTimersRef.current.push(id);
    }

    const triggerId = window.setTimeout(() => {
      void safeEmit(EVENTS.gesture, {
        type,
        state: "TRIGGERED" as const,
        progress: 1,
        anchor: { x: 0.5, y: 0.48, z: 0 },
        timestamp: performance.now(),
        action,
      });
    }, (steps + 1) * 45);
    demoTimersRef.current.push(triggerId);
  };

  const runDemoVolumeGauge = () => {
    clearDemoTimers();
    if (paused) {
      void handleSelectAppMode("normal");
    }
    showTempNotice("Emitted radial Volume gauge");

    const now = performance.now();
    void safeEmit(EVENTS.gesture, {
      type: "PINCH_VOLUME" as const,
      state: "CONTINUOUS_ACTIVE" as const,
      progress: 1,
      anchor: { x: 0.5, y: 0.48, z: 0 },
      timestamp: now,
    });

    const levels = [0.35, 0.48, 0.62, 0.72, 0.84, 0.72];
    levels.forEach((value, idx) => {
      const id = window.setTimeout(() => {
        void safeEmit(EVENTS.continuous, {
          channel: "volume" as const,
          value,
          active: true,
          timestamp: performance.now(),
        });
      }, idx * 180);
      demoTimersRef.current.push(id);
    });

    const endId = window.setTimeout(() => {
      void safeEmit(EVENTS.continuous, {
        channel: "volume" as const,
        value: 0.72,
        active: false,
        timestamp: performance.now(),
      });
    }, levels.length * 180 + 350);
    demoTimersRef.current.push(endId);
  };

  const camStatus = cameraStatusLabel(permissions.camera);
  const completedSteps =
    (camStatus.granted ? 1 : 0) + (permissions.accessibility ? 1 : 0);
  const allPermsReady = completedSteps === 2;
  const profileInfo = PROFILE_META[activeApp.profile] ?? PROFILE_META.default;
  const pointerSmoothing = settings.pointerSmoothing ?? DEFAULT_POINTER_SMOOTHING;
  const swipeSensitivity = settings.swipeSensitivity ?? DEFAULT_SWIPE_SENSITIVITY;

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden text-slate-100 select-none">
      {/* Top Stark Header */}
      <header className="shrink-0 border-b border-cyan-500/20 bg-slate-950/85 px-4 py-3 backdrop-blur-md">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-400/40 bg-cyan-500/10 shadow-[0_0_14px_rgba(34,211,238,0.22)]">
              <span className="h-3 w-3 rounded-full bg-cyan-400 shadow-[0_0_10px_#22d3ee]" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <h1 className="text-sm font-semibold tracking-wider text-slate-50 uppercase">
                  AirDeck
                </h1>
                {browserMock && (
                  <span className="rounded border border-amber-400/35 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-wide text-amber-300">
                    MOCK
                  </span>
                )}
              </div>
              <p className="font-mono text-[10px] tracking-wide text-cyan-300/75">
                ON-DEVICE GESTURE HUD
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleToggleTracking()}
            className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wider transition-all ${
              paused
                ? "border-amber-400/50 bg-amber-500/15 text-amber-300 shadow-[0_0_10px_rgba(245,158,11,0.2)]"
                : "border-emerald-400/45 bg-emerald-500/15 text-emerald-300 shadow-[0_0_10px_rgba(16,185,129,0.18)]"
            }`}
            title="Toggle tracking pause (global kill switch: ⌘⇧G)"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                paused ? "bg-amber-400" : "bg-emerald-400 animate-pulse"
              }`}
            />
            {paused ? "PAUSED" : "TRACKING"}
          </button>
        </div>

        {paused && (
          <div className="mt-2.5 flex items-center justify-between rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
            <span>Camera & gestures paused (⌘⇧G kill switch)</span>
            <button
              type="button"
              onClick={() => void handleToggleTracking()}
              className="cursor-pointer font-mono text-[10px] font-semibold text-amber-300 underline decoration-amber-400/60 underline-offset-2 hover:text-amber-100"
            >
              Resume
            </button>
          </div>
        )}
      </header>

      {/* Main Scrollable Content */}
      <main className="settings-scroll flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {/* Master Mode Segmented Control */}
        <section className="mode-card-glow rounded-xl border border-cyan-500/30 bg-slate-900/80 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold tracking-wide text-slate-50">
              Mode
            </span>
            <span className="font-mono text-[10px] text-cyan-300/80">
              Cmd+Shift+G off/on · Cmd+Shift+W window · Cmd+Shift+M cursor
            </span>
          </div>

          <div
            role="radiogroup"
            aria-label="Mode"
            className="mt-2.5 grid grid-cols-5 gap-1 rounded-lg border border-slate-800 bg-slate-950/85 p-1"
          >
            {APP_MODE_OPTIONS.map((opt) => {
              const active = appMode === opt.mode;
              const activeClass =
                opt.mode === "off"
                  ? "border-amber-400/50 bg-amber-500/20 text-amber-200 shadow-[0_0_12px_rgba(245,158,11,0.2)]"
                  : opt.mode === "idle"
                    ? "border-slate-400/50 bg-slate-500/20 text-slate-200 shadow-[0_0_12px_rgba(148,163,184,0.2)]"
                    : opt.mode === "window"
                      ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.22)]"
                      : "border-cyan-400/50 bg-cyan-500/20 text-cyan-100 shadow-[0_0_12px_rgba(34,211,238,0.22)]";
              return (
                <button
                  key={opt.mode}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => void handleSelectAppMode(opt.mode)}
                  className={`cursor-pointer rounded-md border px-2 py-1.5 text-center font-mono text-[11px] font-semibold transition-all ${
                    active
                      ? activeClass
                      : "border-transparent text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <ul className="mt-2 space-y-0.5 text-[10.5px] leading-snug">
            {APP_MODE_OPTIONS.map((opt) => {
              const active = appMode === opt.mode;
              return (
                <li
                  key={opt.mode}
                  className={`truncate ${
                    active ? "font-medium text-slate-100" : "text-slate-400"
                  }`}
                >
                  <span className="font-mono font-semibold">{opt.label}</span>
                  {" = "}
                  {opt.help}
                </li>
              );
            })}
          </ul>
        </section>

        {/* Prominent Window Mode Card */}
        <section
          className={`rounded-xl border p-3 transition-colors ${
            windowMode
              ? "window-mode-card-active border-emerald-400/60 bg-emerald-950/30"
              : "border-cyan-500/25 bg-slate-900/75"
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold tracking-wide text-slate-50">
                  Window Mode
                </span>
                <span
                  className={`rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                    windowMode
                      ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-200"
                      : "border-slate-700 bg-slate-800/80 text-slate-400"
                  }`}
                >
                  {windowMode ? "ON" : "OFF"}
                </span>
              </div>
              <p className="mt-0.5 font-mono text-[10px] text-cyan-300/80">
                Hand-as-window-manager · Shortcut: Cmd+Shift+W
              </p>
            </div>
            <Switch
              checked={windowMode}
              onChange={(next) => void handleToggleWindowMode(next)}
              label="Toggle Window Mode"
            />
          </div>

          <p className="mt-2 font-mono text-[10px] text-slate-400">
            Live status: {formatPerfStatus(perfStats)}
          </p>

          <ul className="mt-2.5 grid grid-cols-1 gap-1 rounded-lg border border-slate-800/90 bg-slate-950/60 p-2 text-[11px] text-slate-300">
            <li>
              two fingers + swipe = choose window, lower fingers to select (swipe back to first = cancel).{" "}
              <span className="text-slate-400">
                Minimised windows appear at the end of the switcher; select one to restore it.
              </span>
            </li>
            <li>pinch + move = grab the selected window, snap by where your hand is on a 3x3 grid (corners = quarter, edge middles = half, centre = free)</li>
            <li>fist hold 1.2 s = minimise window (open hand cancels; restore it from the two-finger switcher)</li>
            <li>thumbs-up hold 0.9 s = new window</li>
            <li>three fingers + swipe left/right = switch desktop</li>
            <li>open-palm swipe up/down = Mission Control / App Exposé</li>
            <li>Shaka (thumb + pinky) hold 1.2 s = switch mode: Normal -&gt; Window -&gt; Cursor</li>
            <li>Thumb sideways (fist, thumb pointing left or right) hold 1.2 s = Idle on/off (returns to the mode you were in)</li>
          </ul>

          <div className="mt-2.5 border-t border-slate-800/80 pt-2.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="swipe-sensitivity-slider"
                className="font-mono text-[10px] font-semibold tracking-widest text-slate-400 uppercase"
              >
                Swipe sensitivity
              </label>
              <div className="flex items-center gap-2">
                <span className="rounded border border-cyan-400/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-300">
                  {swipeSensitivity.toFixed(2)}
                </span>
                {swipeSensitivity !== DEFAULT_SWIPE_SENSITIVITY && (
                  <button
                    type="button"
                    onClick={() =>
                      handleSwipeSensitivityChange(DEFAULT_SWIPE_SENSITIVITY)
                    }
                    className="cursor-pointer font-mono text-[10px] text-slate-400 hover:text-cyan-300"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            <input
              id="swipe-sensitivity-slider"
              type="range"
              min={MIN_SWIPE_SENSITIVITY}
              max={MAX_SWIPE_SENSITIVITY}
              step={0.05}
              value={swipeSensitivity}
              onChange={(e) =>
                handleSwipeSensitivityChange(Number(e.target.value))
              }
              className="stark-slider mt-2 w-full"
            />

            <div className="mt-1.5 flex justify-between font-mono text-[10px] text-slate-500">
              <span>Needs bigger swipe</span>
              <span>Default 0.70</span>
              <span>Easier swipe</span>
            </div>

            <p className="mt-1 text-[10px] text-slate-400">
              Raise it if swipes do not register; lower it if the window selection jumps by itself
            </p>
          </div>

          <p className="mt-2 rounded-md border border-slate-800 bg-slate-950/55 px-2 py-1 text-[10px] text-slate-400">
            Desktop switching needs the macOS shortcut &lsquo;Move left/right a space&rsquo; enabled (System Settings &gt; Keyboard &gt; Keyboard Shortcuts &gt; Mission Control).
          </p>

          <p
            className={`mt-2 rounded-md border px-2 py-1 text-[10px] ${
              permissions.accessibility
                ? "border-slate-800 bg-slate-950/55 text-slate-400"
                : "border-amber-400/35 bg-amber-500/10 text-amber-200"
            }`}
          >
            Accessibility + Automation permissions are required to focus, move,
            and close windows.
          </p>
        </section>

        {/* Demoted Pointer Mode Card (Experimental) */}
        <details
          open={pointerMode || undefined}
          className={`rounded-xl border transition-colors ${
            pointerMode
              ? "pointer-mode-card-active border-cyan-400/60 bg-cyan-950/35"
              : "border-slate-800 bg-slate-900/50"
          }`}
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-xs font-medium text-slate-300 hover:text-slate-100">
            <span className="font-mono text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
              Experimental: cursor control
            </span>
            <span
              className={`rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                pointerMode
                  ? "border-cyan-400/50 bg-cyan-500/20 text-cyan-200"
                  : "border-slate-700 bg-slate-800/80 text-slate-400"
              }`}
            >
              {pointerMode ? "ON" : "OFF"}
            </span>
          </summary>

          <div className="border-t border-slate-800/80 p-3 pt-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold tracking-wide text-slate-50">
                    Pointer Mode
                  </span>
                </div>
                <p className="mt-0.5 font-mono text-[10px] text-cyan-300/80">
                  Hand-as-mouse · Shortcut: Cmd+Shift+M
                </p>
              </div>
              <Switch
                checked={pointerMode}
                onChange={(next) => void handleTogglePointerMode(next)}
                label="Toggle Pointer Mode"
              />
            </div>

            <p className="mt-2 text-[11px] leading-relaxed text-slate-300">
              Quick pinch = click · Hold pinch = drag · Peace sign = scroll ·
              Volume dial off in pointer mode.
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
              Click (pinch), then: fist hold = close, open palm hold = maximise,
              two fingers hold = minimise
            </p>

            <div className="mt-2.5 border-t border-slate-800/80 pt-2.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="pointer-smoothing-slider"
                  className="font-mono text-[10px] font-semibold tracking-widest text-slate-400 uppercase"
                >
                  Pointer smoothing
                </label>
                <div className="flex items-center gap-2">
                  <span className="rounded border border-cyan-400/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-300">
                    {pointerSmoothing.toFixed(2)}
                  </span>
                  {pointerSmoothing !== DEFAULT_POINTER_SMOOTHING && (
                    <button
                      type="button"
                      onClick={() =>
                        handlePointerSmoothingChange(DEFAULT_POINTER_SMOOTHING)
                      }
                      className="cursor-pointer font-mono text-[10px] text-slate-400 hover:text-cyan-300"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>

              <input
                id="pointer-smoothing-slider"
                type="range"
                min={MIN_POINTER_SMOOTHING}
                max={MAX_POINTER_SMOOTHING}
                step={0.05}
                value={pointerSmoothing}
                onChange={(e) =>
                  handlePointerSmoothingChange(Number(e.target.value))
                }
                className="stark-slider mt-2 w-full"
              />

              <div className="mt-1.5 flex justify-between font-mono text-[10px] text-slate-500">
                <span>Responsive</span>
                <span>Default 0.50</span>
                <span>Stable</span>
              </div>

              <p className="mt-1 text-[10px] text-slate-400">
                Raise if the cursor shakes; lower if it feels laggy
              </p>
            </div>

            <p
              className={`mt-2 rounded-md border px-2 py-1 text-[10px] ${
                permissions.accessibility
                  ? "border-slate-800 bg-slate-950/55 text-slate-400"
                  : "border-amber-400/35 bg-amber-500/10 text-amber-200"
              }`}
            >
              Accessibility permission is required to move the cursor.
            </p>
          </div>
        </details>

        {/* Active Profile Indicator */}
        <section className="rounded-xl border border-cyan-500/20 bg-slate-900/65 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] font-semibold tracking-widest text-slate-400 uppercase">
              Active Profile
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${profileInfo.badgeClass}`}
            >
              {profileInfo.label}
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <p className="truncate text-sm font-semibold text-slate-100">
              {activeApp.name}
            </p>
            <span className="shrink-0 font-mono text-[10px] text-cyan-300/70">
              {activeApp.profile}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            {profileInfo.summary}
          </p>
        </section>

        {/* 2-Step Permission Wizard */}
        <section className="rounded-xl border border-cyan-500/20 bg-slate-900/65 p-3">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setWizardExpanded((v) => !v)}
              className="flex cursor-pointer items-center gap-2 text-left"
            >
              <span className="font-mono text-[10px] font-semibold tracking-widest text-slate-400 uppercase">
                Permissions Setup
              </span>
              <span
                className={`rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                  allPermsReady
                    ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                    : "border-amber-400/40 bg-amber-500/15 text-amber-300"
                }`}
              >
                {completedSteps}/2 {allPermsReady ? "READY" : "REQUIRED"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void refreshPermissions()}
              disabled={checkingPerms}
              className="cursor-pointer rounded-md border border-slate-700 bg-slate-800/80 px-2 py-0.5 font-mono text-[10px] text-cyan-300 transition hover:border-cyan-400/50 disabled:opacity-50"
            >
              {checkingPerms ? "Checking…" : "Re-check"}
            </button>
          </div>

          {wizardExpanded && (
            <div className="mt-2.5 space-y-2">
              {/* Step 1: Camera */}
              <div className="rounded-lg border border-slate-800 bg-slate-950/65 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`flex h-5 w-5 items-center justify-center rounded-full font-mono text-[10px] font-bold ${
                        camStatus.granted
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-cyan-500/20 text-cyan-300"
                      }`}
                    >
                      {camStatus.granted ? "✓" : "1"}
                    </span>
                    <span className="text-xs font-semibold text-slate-100">
                      Camera Access
                    </span>
                  </div>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${camStatus.toneClass}`}
                  >
                    {camStatus.text}
                  </span>
                </div>
                <p className="mt-1 pl-7 text-[11px] text-slate-400">
                  Tracks hand landmarks locally on-device. No frames ever leave
                  your Mac.
                </p>
                {!camStatus.granted && (
                  <div className="mt-2 pl-7">
                    <button
                      type="button"
                      onClick={() => void handleOpenPermission("camera")}
                      className="cursor-pointer rounded-md border border-cyan-400/45 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/25"
                    >
                      Open Camera Settings
                    </button>
                  </div>
                )}
              </div>

              {/* Step 2: Accessibility */}
              <div className="rounded-lg border border-slate-800 bg-slate-950/65 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`flex h-5 w-5 items-center justify-center rounded-full font-mono text-[10px] font-bold ${
                        permissions.accessibility
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-cyan-500/20 text-cyan-300"
                      }`}
                    >
                      {permissions.accessibility ? "✓" : "2"}
                    </span>
                    <span className="text-xs font-semibold text-slate-100">
                      Accessibility Access
                    </span>
                  </div>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                      permissions.accessibility
                        ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                        : "border-amber-400/40 bg-amber-500/15 text-amber-300"
                    }`}
                  >
                    {permissions.accessibility ? "Granted" : "Required"}
                  </span>
                </div>
                <p className="mt-1 pl-7 text-[11px] text-slate-400">
                  Enables slide navigation, media playback, scroll, and volume
                  actions.
                </p>
                {!permissions.accessibility && (
                  <div className="mt-2 pl-7">
                    <button
                      type="button"
                      onClick={() => void handleOpenPermission("accessibility")}
                      className="cursor-pointer rounded-md border border-cyan-400/45 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-500/25"
                    >
                      Open Accessibility Settings
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Per-Gesture Toggles */}
        <section className="rounded-xl border border-cyan-500/20 bg-slate-900/65 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-[10px] font-semibold tracking-widest text-slate-400 uppercase">
              Gestures
            </span>
            <span className="font-mono text-[10px] text-slate-500">
              {Object.values(settings.enabled).filter(Boolean).length}/
              {GESTURE_METADATA.length} enabled
            </span>
          </div>

          <div className="divide-y divide-slate-800/80">
            {GESTURE_METADATA.map((item) => {
              const isEnabled = settings.enabled[item.type];
              const blockedByPointer =
                pointerMode && !isGestureAvailableInPointerMode(item.type);
              const dwell = effectiveDwellMs(
                item.baseDwellMs,
                settings.dwellScale,
              );
              return (
                <div
                  key={item.type}
                  className="flex items-center justify-between gap-3 py-2 first:pt-0.5 last:pb-0.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`text-xs font-medium ${
                          isEnabled && !blockedByPointer
                            ? "text-slate-100"
                            : "text-slate-500"
                        }`}
                      >
                        {item.title}
                      </span>
                      <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[9px] text-cyan-300/80">
                        {dwell > 0 ? `${dwell}ms` : "velocity"}
                      </span>
                      {blockedByPointer && (
                        <span className="rounded border border-slate-700 bg-slate-800/90 px-1.5 py-0.5 font-mono text-[9px] text-slate-400">
                          OFF IN POINTER
                        </span>
                      )}
                    </div>
                    <p className="truncate text-[11px] text-slate-400">
                      {item.poseHint} · {item.actionHint}
                    </p>
                  </div>
                  <Switch
                    checked={isEnabled}
                    onChange={(next) => handleToggleGesture(item.type, next)}
                    label={`Toggle ${item.title}`}
                    accent={item.type === "MIC_MUTE" ? "amber" : "cyan"}
                  />
                </div>
              );
            })}
          </div>
        </section>

        {/* Dwell Sensitivity Slider */}
        <section className="rounded-xl border border-cyan-500/20 bg-slate-900/65 p-3">
          <div className="flex items-center justify-between">
            <label
              htmlFor="dwell-scale-slider"
              className="font-mono text-[10px] font-semibold tracking-widest text-slate-400 uppercase"
            >
              Dwell Sensitivity
            </label>
            <div className="flex items-center gap-2">
              <span className="rounded border border-cyan-400/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-300">
                {settings.dwellScale.toFixed(2)}×
              </span>
              {settings.dwellScale !== DEFAULT_DWELL_SCALE && (
                <button
                  type="button"
                  onClick={() => handleDwellScaleChange(DEFAULT_DWELL_SCALE)}
                  className="cursor-pointer font-mono text-[10px] text-slate-400 hover:text-cyan-300"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          <input
            id="dwell-scale-slider"
            type="range"
            min={MIN_DWELL_SCALE}
            max={MAX_DWELL_SCALE}
            step={0.05}
            value={settings.dwellScale}
            onChange={(e) => handleDwellScaleChange(Number(e.target.value))}
            className="stark-slider mt-3 w-full"
          />

          <div className="mt-1.5 flex justify-between font-mono text-[10px] text-slate-500">
            <span>Fast 0.5×</span>
            <span>Default 1.0×</span>
            <span>Deliberate 2.0×</span>
          </div>
        </section>

        {/* Demo / Stark Debug HUD */}
        <section className="rounded-xl border border-cyan-500/20 bg-slate-900/65 p-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="font-mono text-[10px] font-semibold tracking-widest text-slate-400 uppercase">
                Stark Debug HUD
              </p>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Show 21-landmark neon corner skeleton overlay
              </p>
            </div>
            <Switch
              checked={settings.debugHud}
              onChange={handleToggleDebugHud}
              label="Toggle Stark Debug HUD"
            />
          </div>

          <div className="mt-3 border-t border-slate-800/80 pt-2.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-mono text-[10px] tracking-wider text-slate-400 uppercase">
                HUD Test Triggers
              </span>
              {demoNotice && (
                <span className="font-mono text-[10px] text-cyan-300">
                  {demoNotice}
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() =>
                  runDemoDwellAndTrigger("OPEN_PALM", "PLAY_PAUSE", "PLAY/PAUSE")
                }
                className="cursor-pointer rounded-md border border-cyan-500/30 bg-slate-950/75 px-2 py-1.5 font-mono text-[10px] text-cyan-200 transition hover:border-cyan-400/60 hover:bg-cyan-500/15"
              >
                Play/Pause
              </button>
              <button
                type="button"
                onClick={() =>
                  runDemoDwellAndTrigger("MIC_MUTE", "MIC_TOGGLE", "MIC MUTED")
                }
                className="cursor-pointer rounded-md border border-amber-500/30 bg-slate-950/75 px-2 py-1.5 font-mono text-[10px] text-amber-200 transition hover:border-amber-400/60 hover:bg-amber-500/15"
              >
                Mic Muted
              </button>
              <button
                type="button"
                onClick={runDemoVolumeGauge}
                className="cursor-pointer rounded-md border border-cyan-500/30 bg-slate-950/75 px-2 py-1.5 font-mono text-[10px] text-cyan-200 transition hover:border-cyan-400/60 hover:bg-cyan-500/15"
              >
                Vol Gauge
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Compact Footer */}
      <footer className="shrink-0 border-t border-cyan-500/15 bg-slate-950/80 px-4 py-2 font-mono text-[10px] text-slate-500">
        <div className="flex items-center justify-between">
          <span>Kill: ⌘⇧G · Window: ⌘⇧W · Pointer: ⌘⇧M</span>
          <span>100% On-Device · Zero Network</span>
        </div>
      </footer>
    </div>
  );
}

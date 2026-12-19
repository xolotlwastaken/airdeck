import type { GestureType, Settings } from "../contracts/gestures";

export const SETTINGS_STORAGE_KEY = "airdeck:settings:v1";
export const MIN_DWELL_SCALE = 0.5;
export const MAX_DWELL_SCALE = 2.0;
export const DEFAULT_DWELL_SCALE = 1.0;
export const MIN_POINTER_SMOOTHING = 0;
export const MAX_POINTER_SMOOTHING = 1;
export const DEFAULT_POINTER_SMOOTHING = 0.5;
export const MIN_SWIPE_SENSITIVITY = 0;
export const MAX_SWIPE_SENSITIVITY = 1;
export const DEFAULT_SWIPE_SENSITIVITY = 0.7;
export const MAX_PINNED_APPS = 8;
export const DEFAULT_PINNED_APPS: readonly string[] = [
  "Safari",
  "Finder",
  "Terminal",
  "Notes",
  "Messages",
  "Spotify",
  "Calendar",
  "System Settings",
];

export interface GestureMetadata {
  type: GestureType;
  title: string;
  poseHint: string;
  actionHint: string;
  baseDwellMs: number;
  cooldownMs: number;
  kind: "discrete" | "continuous";
}

/** Exact dwell & cooldown thresholds from docs/STATE_MACHINE.md */
export const GESTURE_METADATA: readonly GestureMetadata[] = [
  {
    type: "OPEN_PALM",
    title: "Open Palm",
    poseHint: "Hold 5 fingers open",
    actionHint: "Play / Pause",
    baseDwellMs: 350,
    cooldownMs: 1200,
    kind: "discrete",
  },
  {
    type: "SWIPE_LEFT",
    title: "Swipe Left",
    poseHint: "Fast hand sweep left",
    actionHint: "Prev Slide / Skip -10s",
    baseDwellMs: 0,
    cooldownMs: 800,
    kind: "discrete",
  },
  {
    type: "SWIPE_RIGHT",
    title: "Swipe Right",
    poseHint: "Fast hand sweep right",
    actionHint: "Next Slide / Skip +10s",
    baseDwellMs: 0,
    cooldownMs: 800,
    kind: "discrete",
  },
  {
    type: "PINCH_VOLUME",
    title: "Pinch Volume",
    poseHint: "Pinch & slide up/down",
    actionHint: "Live System Volume",
    baseDwellMs: 400,
    cooldownMs: 300,
    kind: "continuous",
  },
  {
    type: "MIC_MUTE",
    title: "Mic Mute",
    poseHint: "Closed fist or shush",
    actionHint: "Toggle Microphone",
    baseDwellMs: 450,
    cooldownMs: 1500,
    kind: "discrete",
  },
  {
    type: "PEACE_SCROLL",
    title: "Peace Scroll",
    poseHint: "Peace sign & move",
    actionHint: "Smooth Vertical Scroll",
    baseDwellMs: 250,
    cooldownMs: 300,
    kind: "continuous",
  },
] as const;

export const GESTURE_TYPES: readonly GestureType[] = GESTURE_METADATA.map(
  (item) => item.type,
);

export const DEFAULT_SETTINGS: Settings = {
  enabled: {
    OPEN_PALM: true,
    SWIPE_LEFT: true,
    SWIPE_RIGHT: true,
    PINCH_VOLUME: true,
    MIC_MUTE: true,
    PEACE_SCROLL: true,
  },
  dwellScale: DEFAULT_DWELL_SCALE,
  debugHud: false,
  pointerSmoothing: DEFAULT_POINTER_SMOOTHING,
  swipeSensitivity: DEFAULT_SWIPE_SENSITIVITY,
  pinnedApps: [...DEFAULT_PINNED_APPS],
};

export function clampDwellScale(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_DWELL_SCALE;
  }
  const clamped = Math.min(MAX_DWELL_SCALE, Math.max(MIN_DWELL_SCALE, value));
  return Math.round(clamped * 100) / 100;
}

function clampUnitInterval(value: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  const clamped = Math.min(1, Math.max(0, value));
  return Math.round(clamped * 100) / 100;
}

export function clampPointerSmoothing(value: number): number {
  return clampUnitInterval(value, DEFAULT_POINTER_SMOOTHING);
}

export function clampSwipeSensitivity(value: number): number {
  return clampUnitInterval(value, DEFAULT_SWIPE_SENSITIVITY);
}

export function sanitizePinnedApps(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_PINNED_APPS];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= MAX_PINNED_APPS) break;
  }
  return result;
}

export function addPinnedApp(apps: readonly string[], name: string): string[] {
  const trimmed = name.trim();
  if (!trimmed || apps.length >= MAX_PINNED_APPS || apps.includes(trimmed)) {
    return [...apps];
  }
  return [...apps, trimmed];
}

export function removePinnedApp(apps: readonly string[], index: number): string[] {
  if (index < 0 || index >= apps.length) {
    return [...apps];
  }
  return apps.filter((_, i) => i !== index);
}

export function movePinnedApp(
  apps: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  if (
    fromIndex < 0 ||
    fromIndex >= apps.length ||
    toIndex < 0 ||
    toIndex >= apps.length ||
    fromIndex === toIndex
  ) {
    return [...apps];
  }
  const next = [...apps];
  const [item] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, item);
  return next;
}

export function sanitizeSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== "object") {
    return {
      enabled: { ...DEFAULT_SETTINGS.enabled },
      dwellScale: DEFAULT_SETTINGS.dwellScale,
      debugHud: DEFAULT_SETTINGS.debugHud,
      pointerSmoothing: DEFAULT_SETTINGS.pointerSmoothing,
      swipeSensitivity: DEFAULT_SETTINGS.swipeSensitivity,
      pinnedApps: [...DEFAULT_PINNED_APPS],
    };
  }

  const record = raw as Record<string, unknown>;
  const rawEnabled =
    record.enabled && typeof record.enabled === "object"
      ? (record.enabled as Record<string, unknown>)
      : {};

  const enabled: Record<GestureType, boolean> = {
    OPEN_PALM:
      typeof rawEnabled.OPEN_PALM === "boolean"
        ? rawEnabled.OPEN_PALM
        : DEFAULT_SETTINGS.enabled.OPEN_PALM,
    SWIPE_LEFT:
      typeof rawEnabled.SWIPE_LEFT === "boolean"
        ? rawEnabled.SWIPE_LEFT
        : DEFAULT_SETTINGS.enabled.SWIPE_LEFT,
    SWIPE_RIGHT:
      typeof rawEnabled.SWIPE_RIGHT === "boolean"
        ? rawEnabled.SWIPE_RIGHT
        : DEFAULT_SETTINGS.enabled.SWIPE_RIGHT,
    PINCH_VOLUME:
      typeof rawEnabled.PINCH_VOLUME === "boolean"
        ? rawEnabled.PINCH_VOLUME
        : DEFAULT_SETTINGS.enabled.PINCH_VOLUME,
    MIC_MUTE:
      typeof rawEnabled.MIC_MUTE === "boolean"
        ? rawEnabled.MIC_MUTE
        : DEFAULT_SETTINGS.enabled.MIC_MUTE,
    PEACE_SCROLL:
      typeof rawEnabled.PEACE_SCROLL === "boolean"
        ? rawEnabled.PEACE_SCROLL
        : DEFAULT_SETTINGS.enabled.PEACE_SCROLL,
  };

  const dwellScale =
    typeof record.dwellScale === "number"
      ? clampDwellScale(record.dwellScale)
      : DEFAULT_SETTINGS.dwellScale;

  const debugHud =
    typeof record.debugHud === "boolean"
      ? record.debugHud
      : DEFAULT_SETTINGS.debugHud;

  const pointerSmoothing =
    typeof record.pointerSmoothing === "number"
      ? clampPointerSmoothing(record.pointerSmoothing)
      : DEFAULT_POINTER_SMOOTHING;

  const swipeSensitivity =
    typeof record.swipeSensitivity === "number"
      ? clampSwipeSensitivity(record.swipeSensitivity)
      : DEFAULT_SWIPE_SENSITIVITY;

  const pinnedApps = sanitizePinnedApps(record.pinnedApps);

  return {
    enabled,
    dwellScale,
    debugHud,
    pointerSmoothing,
    swipeSensitivity,
    pinnedApps,
  };
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadSettings(
  storage?: Pick<Storage, "getItem"> | null,
): Settings {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) {
    return sanitizeSettings(null);
  }
  try {
    const raw = target.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return sanitizeSettings(null);
    }
    return sanitizeSettings(JSON.parse(raw));
  } catch {
    return sanitizeSettings(null);
  }
}

export function saveSettings(
  settings: Settings,
  storage?: Pick<Storage, "setItem"> | null,
): Settings {
  const clean = sanitizeSettings(settings);
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (target) {
    try {
      target.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore storage quota / privacy mode write errors
    }
  }
  return clean;
}

export function effectiveDwellMs(
  baseDwellMs: number,
  dwellScale: number,
): number {
  if (baseDwellMs <= 0) return 0;
  return Math.round(baseDwellMs * clampDwellScale(dwellScale));
}

/** In pointer mode, discrete gestures and PINCH_VOLUME are disabled; PEACE_SCROLL remains active. */
export function isGestureAvailableInPointerMode(gesture: GestureType): boolean {
  return gesture === "PEACE_SCROLL";
}

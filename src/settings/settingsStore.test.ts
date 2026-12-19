import { describe, expect, it } from "vitest";
import {
  DEFAULT_PINNED_APPS,
  DEFAULT_POINTER_SMOOTHING,
  DEFAULT_SETTINGS,
  DEFAULT_SWIPE_SENSITIVITY,
  GESTURE_METADATA,
  MAX_PINNED_APPS,
  SETTINGS_STORAGE_KEY,
  addPinnedApp,
  clampDwellScale,
  clampPointerSmoothing,
  clampSwipeSensitivity,
  effectiveDwellMs,
  isGestureAvailableInPointerMode,
  loadSettings,
  movePinnedApp,
  removePinnedApp,
  sanitizePinnedApps,
  sanitizeSettings,
  saveSettings,
} from "./settingsStore";
import type { GestureType, Settings } from "../contracts/gestures";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
}

describe("settingsStore", () => {
  it("clamps dwellScale to [0.5, 2.0] and falls back to 1.0 on non-finite values", () => {
    expect(clampDwellScale(0.1)).toBe(0.5);
    expect(clampDwellScale(0.5)).toBe(0.5);
    expect(clampDwellScale(1.25)).toBe(1.25);
    expect(clampDwellScale(2.0)).toBe(2.0);
    expect(clampDwellScale(4.5)).toBe(2.0);
    expect(clampDwellScale(Number.NaN)).toBe(1.0);
    expect(clampDwellScale(Number.POSITIVE_INFINITY)).toBe(1.0);
  });

  it("clamps pointerSmoothing to [0, 1] and falls back to 0.5 on non-finite values", () => {
    expect(DEFAULT_POINTER_SMOOTHING).toBe(0.5);
    expect(DEFAULT_SETTINGS.pointerSmoothing).toBe(0.5);
    expect(clampPointerSmoothing(-0.2)).toBe(0);
    expect(clampPointerSmoothing(0)).toBe(0);
    expect(clampPointerSmoothing(0.35)).toBe(0.35);
    expect(clampPointerSmoothing(1)).toBe(1);
    expect(clampPointerSmoothing(1.8)).toBe(1);
    expect(clampPointerSmoothing(Number.NaN)).toBe(0.5);
    expect(clampPointerSmoothing(Number.POSITIVE_INFINITY)).toBe(0.5);
  });

  it("clamps swipeSensitivity to [0, 1] and falls back to 0.7 on non-finite values", () => {
    expect(DEFAULT_SWIPE_SENSITIVITY).toBe(0.7);
    expect(DEFAULT_SETTINGS.swipeSensitivity).toBe(0.7);
    expect(clampSwipeSensitivity(-0.2)).toBe(0);
    expect(clampSwipeSensitivity(0)).toBe(0);
    expect(clampSwipeSensitivity(0.35)).toBe(0.35);
    expect(clampSwipeSensitivity(1)).toBe(1);
    expect(clampSwipeSensitivity(1.8)).toBe(1);
    expect(clampSwipeSensitivity(Number.NaN)).toBe(0.7);
    expect(clampSwipeSensitivity(Number.POSITIVE_INFINITY)).toBe(0.7);
  });

  it("sanitizes partial or malformed persisted settings safely", () => {
    const sanitized = sanitizeSettings({
      enabled: { OPEN_PALM: false, SWIPE_LEFT: "yes" },
      dwellScale: 99,
      debugHud: true,
    });

    expect(sanitized.enabled.OPEN_PALM).toBe(false);
    expect(sanitized.enabled.SWIPE_LEFT).toBe(true);
    expect(sanitized.enabled.PINCH_VOLUME).toBe(true);
    expect(sanitized.dwellScale).toBe(2.0);
    expect(sanitized.debugHud).toBe(true);
    expect(sanitized.pointerSmoothing).toBe(0.5);
    expect(sanitized.swipeSensitivity).toBe(0.7);

    expect(sanitizeSettings({ pointerSmoothing: "fast" }).pointerSmoothing).toBe(0.5);
    expect(sanitizeSettings({ pointerSmoothing: -1 }).pointerSmoothing).toBe(0);
    expect(sanitizeSettings({ pointerSmoothing: 2 }).pointerSmoothing).toBe(1);

    expect(sanitizeSettings({ swipeSensitivity: "easy" }).swipeSensitivity).toBe(0.7);
    expect(sanitizeSettings({ swipeSensitivity: -1 }).swipeSensitivity).toBe(0);
    expect(sanitizeSettings({ swipeSensitivity: 2 }).swipeSensitivity).toBe(1);
    expect(sanitizeSettings({ swipeSensitivity: 0.45 }).swipeSensitivity).toBe(0.45);

    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings("corrupt")).toEqual(DEFAULT_SETTINGS);
  });

  it("migrates legacy localStorage settings without pointerSmoothing to default 0.5", () => {
    const legacyStorage = createMemoryStorage({
      [SETTINGS_STORAGE_KEY]: JSON.stringify({
        enabled: {
          OPEN_PALM: false,
          SWIPE_LEFT: true,
          SWIPE_RIGHT: true,
          PINCH_VOLUME: true,
          MIC_MUTE: false,
          PEACE_SCROLL: true,
        },
        dwellScale: 1.5,
        debugHud: true,
      }),
    });

    const loaded = loadSettings(legacyStorage);
    expect(loaded).toEqual({
      enabled: {
        OPEN_PALM: false,
        SWIPE_LEFT: true,
        SWIPE_RIGHT: true,
        PINCH_VOLUME: true,
        MIC_MUTE: false,
        PEACE_SCROLL: true,
      },
      dwellScale: 1.5,
      debugHud: true,
      pointerSmoothing: 0.5,
      swipeSensitivity: 0.7,
      pinnedApps: [...DEFAULT_PINNED_APPS],
    });
  });

  it("migrates saved v7 settings without swipeSensitivity to default 0.7", () => {
    const v7Storage = createMemoryStorage({
      [SETTINGS_STORAGE_KEY]: JSON.stringify({
        enabled: {
          OPEN_PALM: true,
          SWIPE_LEFT: true,
          SWIPE_RIGHT: true,
          PINCH_VOLUME: true,
          MIC_MUTE: true,
          PEACE_SCROLL: true,
        },
        dwellScale: 1.0,
        debugHud: false,
        pointerSmoothing: 0.6,
        pinnedApps: ["Safari", "Terminal"],
      }),
    });

    const loaded = loadSettings(v7Storage);
    expect(loaded.swipeSensitivity).toBe(0.7);
    expect(loaded.pointerSmoothing).toBe(0.6);
    expect(loaded.pinnedApps).toEqual(["Safari", "Terminal"]);
  });

  it("loads defaults when storage is empty or contains invalid JSON", () => {
    const emptyStorage = createMemoryStorage();
    expect(loadSettings(emptyStorage)).toEqual(DEFAULT_SETTINGS);

    const corruptStorage = createMemoryStorage({
      [SETTINGS_STORAGE_KEY]: "{not-valid-json",
    });
    expect(loadSettings(corruptStorage)).toEqual(DEFAULT_SETTINGS);
  });

  it("persists sanitized settings to storage and reloads them intact", () => {
    const storage = createMemoryStorage();
    const custom: Settings = {
      enabled: {
        OPEN_PALM: true,
        SWIPE_LEFT: false,
        SWIPE_RIGHT: true,
        PINCH_VOLUME: true,
        MIC_MUTE: false,
        PEACE_SCROLL: true,
      },
      dwellScale: 1.5,
      debugHud: true,
      pointerSmoothing: 0.75,
      swipeSensitivity: 0.45,
      pinnedApps: ["Safari", "Terminal"],
    };

    const saved = saveSettings(custom, storage);
    expect(saved).toEqual(custom);
    expect(loadSettings(storage)).toEqual(custom);
  });

  it("matches exact base dwell and cooldown thresholds from STATE_MACHINE.md", () => {
    const byType = new Map(GESTURE_METADATA.map((item) => [item.type, item]));
    const expected: Record<GestureType, { dwell: number; cooldown: number }> = {
      OPEN_PALM: { dwell: 350, cooldown: 1200 },
      SWIPE_LEFT: { dwell: 0, cooldown: 800 },
      SWIPE_RIGHT: { dwell: 0, cooldown: 800 },
      PINCH_VOLUME: { dwell: 400, cooldown: 300 },
      MIC_MUTE: { dwell: 450, cooldown: 1500 },
      PEACE_SCROLL: { dwell: 250, cooldown: 300 },
    };

    for (const [type, spec] of Object.entries(expected) as [
      GestureType,
      { dwell: number; cooldown: number },
    ][]) {
      const meta = byType.get(type);
      expect(meta).toBeDefined();
      expect(meta?.baseDwellMs).toBe(spec.dwell);
      expect(meta?.cooldownMs).toBe(spec.cooldown);
    }
  });

  it("scales dwell time by dwellScale while keeping 0ms swipe dwell at 0", () => {
    expect(effectiveDwellMs(350, 1.0)).toBe(350);
    expect(effectiveDwellMs(350, 0.5)).toBe(175);
    expect(effectiveDwellMs(450, 2.0)).toBe(900);
    expect(effectiveDwellMs(0, 2.0)).toBe(0);
  });

  it("keeps only PEACE_SCROLL active during pointer mode per STATE_MACHINE.md", () => {
    expect(isGestureAvailableInPointerMode("PEACE_SCROLL")).toBe(true);
    expect(isGestureAvailableInPointerMode("OPEN_PALM")).toBe(false);
    expect(isGestureAvailableInPointerMode("SWIPE_LEFT")).toBe(false);
    expect(isGestureAvailableInPointerMode("SWIPE_RIGHT")).toBe(false);
    expect(isGestureAvailableInPointerMode("PINCH_VOLUME")).toBe(false);
    expect(isGestureAvailableInPointerMode("MIC_MUTE")).toBe(false);
  });

  it("sanitizes pinnedApps with defaults, trimming, deduping, and max 8 cap", () => {
    expect(DEFAULT_PINNED_APPS).toEqual([
      "Safari",
      "Finder",
      "Terminal",
      "Notes",
      "Messages",
      "Spotify",
      "Calendar",
      "System Settings",
    ]);
    expect(MAX_PINNED_APPS).toBe(8);

    expect(sanitizePinnedApps(undefined)).toEqual(DEFAULT_PINNED_APPS);
    expect(sanitizePinnedApps("not-an-array")).toEqual(DEFAULT_PINNED_APPS);
    expect(sanitizePinnedApps([])).toEqual([]);
    expect(
      sanitizePinnedApps([
        "  Safari ",
        "",
        "   ",
        42,
        "Safari",
        "Arc",
        "Xcode",
        "Slack",
        "Figma",
        "Linear",
        "Notion",
        "Music",
        "ExtraApp",
      ]),
    ).toEqual(["Safari", "Arc", "Xcode", "Slack", "Figma", "Linear", "Notion", "Music"]);
  });

  it("adds, removes, and reorders pinned apps within the 8-app limit", () => {
    const start = ["Safari", "Finder", "Terminal"];
    expect(addPinnedApp(start, "  Notes  ")).toEqual(["Safari", "Finder", "Terminal", "Notes"]);
    expect(addPinnedApp(start, "")).toEqual(start);
    expect(addPinnedApp(start, "Safari")).toEqual(start);

    const full = ["A", "B", "C", "D", "E", "F", "G", "H"];
    expect(addPinnedApp(full, "I")).toEqual(full);

    expect(removePinnedApp(start, 1)).toEqual(["Safari", "Terminal"]);
    expect(removePinnedApp(start, -1)).toEqual(start);

    expect(movePinnedApp(start, 0, 2)).toEqual(["Finder", "Terminal", "Safari"]);
    expect(movePinnedApp(start, 2, 1)).toEqual(["Safari", "Terminal", "Finder"]);
    expect(movePinnedApp(start, 0, -1)).toEqual(start);
  });
});

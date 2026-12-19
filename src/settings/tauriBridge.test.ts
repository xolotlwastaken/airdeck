import { describe, expect, it } from "vitest";
import { EVENTS } from "../contracts/gestures";
import {
  isTauriRuntime,
  safeEmit,
  safeInvoke,
  safeListen,
} from "./tauriBridge";

describe("tauriBridge (non-Tauri fallback)", () => {
  it("reports non-Tauri runtime outside Tauri webview", () => {
    expect(isTauriRuntime()).toBe(false);
  });

  it("defaults get_app_mode to 'normal' before mode mutations", async () => {
    expect(await safeInvoke("get_app_mode")).toBe("normal");
  });

  it("resolves mocked get_permission_status and get_active_app safely without Tauri", async () => {
    const perms = await safeInvoke("get_permission_status");
    expect(["granted", "denied", "undetermined"]).toContain(perms.camera);
    expect(typeof perms.accessibility).toBe("boolean");

    const app = await safeInvoke("get_active_app");
    expect(typeof app.name).toBe("string");
    expect(typeof app.bundleId).toBe("string");
    expect(["presenter", "media", "reading", "default"]).toContain(app.profile);
  });

  it("gets and sets mocked pointer mode state via get_pointer_mode and set_pointer_mode", async () => {
    const initial = await safeInvoke("get_pointer_mode");
    expect(typeof initial).toBe("boolean");

    await safeInvoke("set_pointer_mode", { on: true });
    expect(await safeInvoke("get_pointer_mode")).toBe(true);

    await safeInvoke("set_pointer_mode", { on: false });
    expect(await safeInvoke("get_pointer_mode")).toBe(false);
  });

  it("resolves mocked pointer_move and pointer_button commands without Tauri", async () => {
    await expect(safeInvoke("pointer_move", { x: 0.5, y: 0.4 })).resolves.toBeUndefined();
    await expect(
      safeInvoke("pointer_button", { button: "left", action: "down" }),
    ).resolves.toBeUndefined();
    await expect(
      safeInvoke("pointer_button", { button: "left", action: "up" }),
    ).resolves.toBeUndefined();
  });

  it("delivers events between safeListen and safeEmit in browser/test fallback", async () => {
    const received: Array<{ paused: boolean }> = [];
    const unlisten = await safeListen<{ paused: boolean }>(
      "airdeck://tracking",
      (payload) => received.push(payload),
    );

    await safeEmit("airdeck://tracking", { paused: true });
    expect(received).toEqual([{ paused: true }]);

    unlisten();
    await safeEmit("airdeck://tracking", { paused: false });
    expect(received).toEqual([{ paused: true }]);
  });

  it("delivers EVENTS.mode updates between safeListen and safeEmit", async () => {
    const received: Array<{ pointer: boolean }> = [];
    const unlisten = await safeListen<{ pointer: boolean }>(
      EVENTS.mode,
      (payload) => received.push(payload),
    );

    await safeEmit(EVENTS.mode, { pointer: true });
    await safeEmit(EVENTS.mode, { pointer: false });
    expect(received).toEqual([{ pointer: true }, { pointer: false }]);

    unlisten();
  });

  it("gets and sets mocked window mode state and enforces mutual exclusion with pointer mode", async () => {
    await safeInvoke("set_pointer_mode", { on: true });
    expect(await safeInvoke("get_pointer_mode")).toBe(true);

    await safeInvoke("set_window_mode", { on: true });
    expect(await safeInvoke("get_window_mode")).toBe(true);
    expect(await safeInvoke("get_pointer_mode")).toBe(false);

    await safeInvoke("set_pointer_mode", { on: true });
    expect(await safeInvoke("get_pointer_mode")).toBe(true);
    expect(await safeInvoke("get_window_mode")).toBe(false);
  });

  it("resolves mocked WindowCommands (list_windows, focus_window, drag, switch_desktop, mission_control)", async () => {
    const windows = await safeInvoke("list_windows");
    expect(Array.isArray(windows)).toBe(true);
    expect(windows.length).toBeGreaterThan(0);
    expect(typeof windows[0]?.id).toBe("string");
    expect(typeof windows[0]?.app).toBe("string");

    await expect(safeInvoke("focus_window", { id: windows[0].id })).resolves.toBeUndefined();
    await expect(safeInvoke("close_window")).resolves.toBeUndefined();
    await expect(safeInvoke("new_window")).resolves.toBeUndefined();
    await expect(safeInvoke("begin_window_drag")).resolves.toBeUndefined();
    await expect(safeInvoke("move_window_by", { dx: 0.1, dy: -0.05 })).resolves.toBeUndefined();
    await expect(safeInvoke("end_window_drag", { snap: "left" })).resolves.toBeUndefined();
    await expect(safeInvoke("end_window_drag", { snap: "top-left" })).resolves.toBeUndefined();
    await expect(safeInvoke("switch_desktop", { direction: "left" })).resolves.toBeUndefined();
    await expect(safeInvoke("switch_desktop", { direction: "right" })).resolves.toBeUndefined();
    await expect(safeInvoke("mission_control", { kind: "all" })).resolves.toBeUndefined();
  });

  it("delivers EVENTS.windowMode updates between safeListen and safeEmit", async () => {
    const received: Array<{ window: boolean }> = [];
    const unlisten = await safeListen<{ window: boolean }>(
      EVENTS.windowMode,
      (payload) => received.push(payload),
    );

    await safeEmit(EVENTS.windowMode, { window: true });
    await safeEmit(EVENTS.windowMode, { window: false });
    expect(received).toEqual([{ window: true }, { window: false }]);

    unlisten();
  });

  it("updates state via set_app_mode and dispatches airdeck://app-mode locally", async () => {
    const received: Array<{ mode: string }> = [];
    const unlisten = await safeListen<{ mode: string }>(
      EVENTS.appMode,
      (payload) => received.push(payload),
    );

    await safeInvoke("set_app_mode", { mode: "idle" });
    expect(await safeInvoke("get_app_mode")).toBe("idle");
    expect(await safeInvoke("get_window_mode")).toBe(false);
    expect(await safeInvoke("get_pointer_mode")).toBe(false);

    await safeInvoke("set_app_mode", { mode: "window" });
    expect(await safeInvoke("get_app_mode")).toBe("window");
    expect(await safeInvoke("get_window_mode")).toBe(true);
    expect(await safeInvoke("get_pointer_mode")).toBe(false);

    await safeInvoke("set_app_mode", { mode: "cursor" });
    expect(await safeInvoke("get_app_mode")).toBe("cursor");
    expect(await safeInvoke("get_window_mode")).toBe(false);
    expect(await safeInvoke("get_pointer_mode")).toBe(true);

    await safeInvoke("set_app_mode", { mode: "off" });
    expect(await safeInvoke("get_app_mode")).toBe("off");
    expect(await safeInvoke("get_window_mode")).toBe(false);
    expect(await safeInvoke("get_pointer_mode")).toBe(false);

    await safeInvoke("set_app_mode", { mode: "normal" });
    expect(await safeInvoke("get_app_mode")).toBe("normal");
    expect(await safeInvoke("get_window_mode")).toBe(false);
    expect(await safeInvoke("get_pointer_mode")).toBe(false);

    await safeInvoke("set_app_mode", { mode: "idle" });
    await safeInvoke("set_window_mode", { on: true });
    expect(await safeInvoke("get_app_mode")).toBe("window");

    await safeInvoke("set_app_mode", { mode: "idle" });
    await safeInvoke("set_pointer_mode", { on: true });
    expect(await safeInvoke("get_app_mode")).toBe("cursor");

    expect(received).toEqual([
      { mode: "idle" },
      { mode: "window" },
      { mode: "cursor" },
      { mode: "off" },
      { mode: "normal" },
      { mode: "idle" },
      { mode: "idle" },
    ]);

    unlisten();
  });
});

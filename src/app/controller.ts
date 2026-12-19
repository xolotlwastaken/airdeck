/** Orchestrator wiring: Vision -> Profile Router -> Rust IPC + HUD events. Runs inside the HUD window. */
import { createVisionPipeline, createVolumeDispatchThrottle, DEFAULT_BINDINGS } from "../vision";
import { safeInvoke, safeListen, safeEmit } from "../settings/tauriBridge";
import { loadSettings } from "../settings/settingsStore";
import { EVENTS, type ActionId, type AppMode, type GestureType, type ProfileId, type Settings, type WindowCommand, type WindowInfo } from "../contracts/gestures";

type Bindings = Partial<Record<GestureType, ActionId>>;

/** Active Profile Router: per-app gesture -> action maps. */
export const PROFILE_BINDINGS: Record<ProfileId, Bindings> = {
  presenter: { ...DEFAULT_BINDINGS, SWIPE_RIGHT: "NEXT_SLIDE", SWIPE_LEFT: "PREV_SLIDE" },
  media: { ...DEFAULT_BINDINGS, SWIPE_RIGHT: "SKIP_FORWARD_10", SWIPE_LEFT: "SKIP_BACK_10" },
  reading: { ...DEFAULT_BINDINGS, SWIPE_RIGHT: "NEXT_SLIDE", SWIPE_LEFT: "PREV_SLIDE" },
  default: { ...DEFAULT_BINDINGS },
};

// Debug trace, dev builds only (vite forwards console.error to the dev log).
const diag = (...a: unknown[]) => { if (import.meta.env.DEV) console.error("[airdeck-diag]", ...a); };

export async function startController(): Promise<() => void> {
  diag("controller starting");
  const pipeline = createVisionPipeline();
  const throttle = createVolumeDispatchThrottle();
  let settings: Settings = loadSettings();
  let debug = settings.debugHud;
  let windowOn = false;
  let pointerOn = false;
  pipeline.setSettings(settings);
  pipeline.setBindings(PROFILE_BINDINGS.default);

  // ---- Window Mode (hand-as-window-manager) ----
  let windows: WindowInfo[] = [];
  const pinned = () => (settings.pinnedApps ?? []).slice(0, 8);
  const pushPinned = () => {
    pipeline.setTileCount(pinned().length);
    forward("airdeck://pinned-apps", pinned());
  };
  let refreshInFlight = false;
  const refreshWindows = async () => {
    if (refreshInFlight) return; // never stack list calls behind a slow backend
    refreshInFlight = true;
    const t0 = performance.now();
    try {
      windows = (await safeInvoke("list_windows")) ?? [];
    } catch (e) {
      console.error("list_windows failed", e);
      windows = [];
    } finally {
      refreshInFlight = false;
    }
    if (performance.now() - t0 > 150) diag("list_windows slow ms", Math.round(performance.now() - t0));
    pipeline.setWindowCount(Math.min(windows.length, 9));
    pipeline.setWindowRects(windows.slice(0, 9).map((w) => w.bounds ?? null));
    forward("airdeck://window-list", windows.slice(0, 9));
    pushPinned();
  };
  // Latest-wins drag dispatch: never queue moves behind a slow backend call.
  let dragInFlight = false;
  let dragPending: { dx: number; dy: number } | null = null;
  const sendDragMove = (dx: number, dy: number) => {
    if (dragInFlight) { dragPending = { dx, dy }; return; }
    dragInFlight = true;
    void safeInvoke("move_window_by", { dx, dy })
      .catch((e: unknown) => console.error("window command failed drag_move", e))
      .finally(() => {
        dragInFlight = false;
        const next = dragPending;
        dragPending = null;
        if (next) sendDragMove(next.dx, next.dy);
      });
  };
  let currentMode: AppMode = "normal";
  // Last non-idle active mode, so waking from idle returns where the user was.
  let lastActiveMode: AppMode = "normal";
  const trackMode = (m: AppMode) => {
    currentMode = m;
    if (m === "normal" || m === "window" || m === "cursor") lastActiveMode = m;
  };
  /** Target of a completed hold. cycle (shaka): normal -> window -> cursor -> normal, idle wakes to the last mode.
   *  idle (sideways thumb): any active mode -> idle, idle -> last active mode. Off is never touched by gesture. */
  const nextAppMode = (m: AppMode, kind: "cycle" | "idle" | undefined): AppMode | null => {
    if (m === "off") return null;
    if (m === "idle") return lastActiveMode;
    if (kind === "idle") return "idle";
    return m === "normal" ? "window" : m === "window" ? "cursor" : "normal";
  };
  let lastPhase = "";
  let lastSel = -2;
  const runWindowCommand = (c: WindowCommand) => {
    if (c.type !== "drag_move") diag("window command", JSON.stringify(c));
    forward("airdeck://window-command", c);
    const fail = (e: unknown) => console.error("window command failed", c.type, e);
    switch (c.type) {
      case "refresh_windows": void refreshWindows(); break;
      case "focus": { const w = windows[c.index]; if (w) safeInvoke("focus_window", { id: w.id }).catch(fail); break; }
      case "close": safeInvoke("close_window").catch(fail); break;
      case "new_window": safeInvoke("new_window").catch(fail); break;
      case "drag_begin": {
        // Move ONLY the selected window: resolve the grabbed list index to its exact window id (omitted = topmost visible).
        const target = c.index !== undefined ? windows[c.index] : undefined;
        (target ? safeInvoke("begin_window_drag", { id: target.id }) : safeInvoke("begin_window_drag")).catch(fail);
        break;
      }
      case "drag_move": sendDragMove(c.dx, c.dy); break;
      case "drag_end": dragPending = null; safeInvoke("end_window_drag", { snap: c.snap }).catch(fail); break;
      case "launch": { const name = pinned()[c.index]; if (name) safeInvoke("launch_app", { name }).catch(fail); break; }
      case "switch_desktop": safeInvoke("switch_desktop", { direction: c.direction }).catch(fail); break;
      case "mission_control": safeInvoke("mission_control", { kind: c.kind }).catch(fail); break;
    }
  };
  const offs: Array<() => void> = [];
  let lastErrAt = 0;
  let lastPerfAt = 0;
  offs.push(
    pipeline.events.on("error", ({ error }) => {
      const now = Date.now();
      if (now - lastErrAt > 2000) { lastErrAt = now; diag("PIPELINE ERROR:", error.message, error.stack?.split("\n")[1] ?? ""); }
    }),
    pipeline.events.on("perf", (p) => {
      const now = Date.now();
      if (now - lastPerfAt > 5000) { lastPerfAt = now; diag("perf", JSON.stringify(p)); }
    }),
  );
  const forward = <T,>(name: string, payload: T) => void safeEmit(name, payload);

  offs.push(
    pipeline.events.on("gesture", (e) => {
      if (e.state === "TRIGGERED") diag("gesture", e.type, e.action ?? "");
      forward(EVENTS.gesture, e);
      if (e.state !== "TRIGGERED" || !e.action) return;
      if (e.action === "MIC_TOGGLE") void safeInvoke("toggle_mic_mute");
      else if (e.action !== "SET_VOLUME" && e.action !== "SCROLL")
        void safeInvoke("execute_action", { action: e.action });
    }),
    pipeline.events.on("continuous", (u) => {
      forward(EVENTS.continuous, u);
      if (!u.active) return;
      if (u.channel === "volume") {
        if (throttle.shouldDispatch(u.value, u.timestamp)) {
          void safeInvoke("set_volume", { level: u.value });
          pipeline.setCurrentVolume(u.value);
        }
      } else void safeInvoke("execute_action", { action: "SCROLL", amount: u.value });
    }),
    // Pointer mode (hand-as-mouse): engine output -> HUD ring + real cursor via Rust.
    pipeline.events.on("pointer", (u) => forward(EVENTS.pointer, u)),
    pipeline.events.on("pointerCommand", (c) => {
      if (c.type === "window_action") {
        diag("window action", c.action);
        void safeInvoke("window_action", { action: c.action }).catch((e: unknown) => console.error("window_action failed", e));
        return;
      }
      if (c.type === "move") void safeInvoke("pointer_move", { x: c.x, y: c.y });
      else void safeInvoke("pointer_button", { button: c.button, action: c.action });
    }),
    pipeline.events.on("perf", (p) => forward(EVENTS.perf, p)),
    pipeline.events.on("swipeProgress", (sp) => forward("airdeck://swipe-progress", sp)),
    // Shaka hold: forward the ring to the HUD; when it completes, cycle Normal -> Window -> Cursor -> Normal.
    pipeline.events.on("modeSwitch", (u) => {
      const next = nextAppMode(currentMode, u.kind);
      if (!next) return; // Off is never reached or left by gesture
      forward(EVENTS.modeSwitch, { progress: u.progress, hand: u.hand, next, kind: u.kind, fired: u.fired });
      if (u.fired) {
        diag("mode switch", u.kind ?? "cycle", currentMode, "->", next);
        void safeInvoke("set_app_mode", { mode: next }).catch((e: unknown) => console.error("set_app_mode failed", e));
      }
    }),
    pipeline.events.on("window", (u) => {
      if (u.phase === "selecting" && u.selectedIndex !== lastSel) { diag("switcher step ->", u.selectedIndex, "of", u.windowCount); }
      lastSel = u.selectedIndex;
      if (u.phase !== lastPhase) { lastPhase = u.phase; diag("window phase", u.phase, "sel", u.selectedIndex, "n", u.windowCount); }
      forward(EVENTS.window, u);
    }),
    pipeline.events.on("windowCommand", runWindowCommand),
    pipeline.events.on("frame", (f) => {
      if (debug || windowOn || pointerOn) forward("airdeck://landmarks", f.landmarks);
    }),
  );

  const un = await Promise.all([
    safeListen<{ profile: ProfileId }>(EVENTS.profile, (p) =>
      pipeline.setBindings(PROFILE_BINDINGS[p.profile] ?? PROFILE_BINDINGS.default)),
    safeListen<Settings>(EVENTS.settings, (s) => { settings = s; debug = s.debugHud; pipeline.setSettings(s); pushPinned(); }),
    safeListen<{ window: boolean }>(EVENTS.windowMode, (m) => {
      diag("window mode", m.window);
      windowOn = m.window;
      pipeline.setWindowMode(m.window);
      if (m.window) void refreshWindows();
    }),
    safeListen<{ pointer: boolean }>(EVENTS.mode, (m) => { pointerOn = m.pointer; pipeline.setPointerMode(m.pointer); }),
    // Kill switch (Cmd/Ctrl+Shift+G or tray): pause() stops every MediaStream track -> webcam LED off.
    safeListen<{ mode: AppMode }>(EVENTS.appMode, (m) => { trackMode(m.mode); pipeline.setIdle(m.mode === "idle"); }),
    safeListen<{ paused: boolean }>(EVENTS.tracking, (t) => void pipeline.setPaused(t.paused)),
  ]);
  offs.push(...un);

  diag("starting pipeline (camera + model)");
  await pipeline.start();
  diag("pipeline started");
  void safeInvoke("get_app_mode").then((m) => { if (m) { trackMode(m); pipeline.setIdle(m === "idle"); } }).catch(() => {});
  // Resync with the Rust side: after a page reload the backend may still have a mode ON.
  try {
    const [win, ptr] = await Promise.all([safeInvoke("get_window_mode"), safeInvoke("get_pointer_mode")]);
    diag("resync modes from backend", JSON.stringify({ window: win, pointer: ptr }));
    if (win) { windowOn = true; pipeline.setWindowMode(true); void refreshWindows(); safeEmit(EVENTS.windowMode, { window: true }); }
    else if (ptr) { pointerOn = true; pipeline.setPointerMode(true); }
  } catch (e) { diag("mode resync failed", String(e)); }
  // Keep the window list warm while Window Mode is on so the switcher opens instantly.
  const warmTimer = setInterval(() => {
    if (windowOn && (lastPhase === "" || lastPhase === "idle")) void refreshWindows();
  }, 1500);
  return () => { clearInterval(warmTimer); offs.forEach((o) => o()); pipeline.stop(); };
}

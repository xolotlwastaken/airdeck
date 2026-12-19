/** AirDeck shared contract. DO NOT edit outside Phase 0 / orchestrator. See docs/STATE_MACHINE.md for thresholds. */

export type GestureType =
  | "OPEN_PALM" // hold 350ms -> play/pause
  | "SWIPE_LEFT"
  | "SWIPE_RIGHT"
  | "PINCH_VOLUME" // continuous
  | "MIC_MUTE" // fist hold OR index-to-lips
  | "PEACE_SCROLL"; // continuous

export type GestureState = "IDLE" | "DWELLING" | "TRIGGERED" | "CONTINUOUS_ACTIVE" | "COOLDOWN";

export type ProfileId = "presenter" | "media" | "reading" | "default";

export type ActionId =
  | "PLAY_PAUSE"
  | "NEXT_SLIDE"
  | "PREV_SLIDE"
  | "SKIP_FORWARD_10"
  | "SKIP_BACK_10"
  | "MIC_TOGGLE"
  | "SET_VOLUME"
  | "SCROLL";

export interface Point3 { x: number; y: number; z: number } // normalized 0..1 (MediaPipe)
export type Landmarks21 = readonly Point3[]; // length 21

export interface GestureEvent {
  type: GestureType;
  state: GestureState;
  /** 0..1 dwell progress, only meaningful in DWELLING */
  progress: number;
  /** normalized screen anchor (mirrored x) for HUD placement */
  anchor: Point3;
  timestamp: number; // performance.now() ms
  /** set when state === TRIGGERED */
  action?: ActionId;
}

export interface ContinuousChannelUpdate {
  channel: "volume" | "scroll";
  /** volume: 0..1 absolute; scroll: signed velocity -1..1 */
  value: number;
  active: boolean;
  timestamp: number;
}

export interface AppProfile {
  id: ProfileId;
  label: string;
  bundleIds: string[]; // macOS bundle ids / process names
  /** gesture -> action mapping for this profile */
  bindings: Partial<Record<GestureType, ActionId>>;
}

export interface HudVisualState {
  visible: boolean;
  gesture: GestureType | null;
  state: GestureState;
  progress: number;
  anchor: Point3;
  label?: string; // e.g. "MIC MUTED"
  volume?: number; // 0..1 while CONTINUOUS_ACTIVE (volume)
  debugSkeleton?: Landmarks21 | null;
  paused: boolean;
}

export interface Settings {
  enabled: Record<GestureType, boolean>;
  dwellScale: number; // 0.5..2, multiplies dwell times
  debugHud: boolean;
  /** 0..1 pointer-mode smoothing. 0 = most responsive, 1 = most stable. Default 0.5. */
  pointerSmoothing?: number;
  /** 0..1 Window Mode swipe sensitivity: higher = easier swipes (lower speed/distance needed). Default 0.7. */
  swipeSensitivity?: number;
  /** App names shown in the Window Mode launcher grid (max 8). */
  pinnedApps?: string[];
}

/** Tauri event names (frontend <-> frontend & backend -> frontend) */
export const EVENTS = {
  modeSwitch: "airdeck://mode-switch", // ModeSwitchUpdate, in-process: shaka-hold progress for the HUD ring + toast
  appMode: "airdeck://app-mode", // payload { mode: AppMode }, emitted on EVERY mode/pause change from any source
  gesture: "airdeck://gesture", // GestureEvent
  continuous: "airdeck://continuous", // ContinuousChannelUpdate
  hud: "airdeck://hud", // HudVisualState
  profile: "airdeck://profile", // { profile: ProfileId, app: string }
  tracking: "airdeck://tracking", // { paused: boolean } emitted by kill switch
  settings: "airdeck://settings", // Settings
  pointer: "airdeck://pointer", // PointerUpdate (vision -> HUD)
  mode: "airdeck://mode", // { pointer: boolean } (shortcut/tray/settings -> everyone)
  windowMode: "airdeck://window-mode", // { window: boolean }
  window: "airdeck://window", // WindowUpdate (vision -> HUD)
  perf: "airdeck://perf", // PerfStats (vision -> HUD), ~1 Hz
} as const;

/** Tauri command names — mirror of src-tauri/src/contracts.rs */
export interface PermissionStatus { camera: "granted" | "denied" | "undetermined"; accessibility: boolean }
export interface ActiveApp { name: string; bundleId: string; profile: ProfileId }
export interface Commands {
  execute_action(args: { action: ActionId; amount?: number }): Promise<void>;
  set_volume(args: { level: number }): Promise<number>;
  toggle_mic_mute(): Promise<boolean>; // returns muted
  get_active_app(): Promise<ActiveApp>;
  set_hud_passthrough(args: { passthrough: boolean }): Promise<void>;
  get_permission_status(): Promise<PermissionStatus>;
  open_permission_settings(args: { kind: "camera" | "accessibility" }): Promise<void>;
}

/** Pointer mode (hand-as-mouse). Coordinates normalized 0..1 over the SCREEN (already mapped from the camera region). */
export interface PointerUpdate {
  x: number;
  y: number;
  phase: "hover" | "pressed" | "dragging"; // pressed = pinch held < 300ms, dragging = pinch held >= 300ms
  /** 0..1, 1 = fingers fully pinched; HUD ring shrinks with it */
  pinch: number;
  active: boolean; // false = fully lost (ring fades out)
  /** "coasting" = hand briefly lost, engine holds/extrapolates the last position (HUD draws a dimmed ring) */
  tracking?: "live" | "coasting";
  /** Cursor mode: a window-action pose is being held after a click; HUD draws a labelled ring at the cursor. null/absent = none. */
  windowAction?: { kind: WindowActionKind; progress: number } | null;
  timestamp: number;
}
export type MouseAction = "down" | "up" | "click";
/** Cursor-mode window actions on the selected (frontmost) window. */
export type WindowActionKind = "close" | "minimize" | "maximize";
export interface PointerCommands {
  pointer_move(args: { x: number; y: number }): Promise<void>;
  pointer_button(args: { button: "left" | "right"; action: MouseAction }): Promise<void>;
}

/* ---------------- Window Mode (hand-as-window-manager) ---------------- */
/** Window rectangle normalized to the main display (0..1). */
export interface NormRect { x: number; y: number; w: number; h: number }
export interface WindowInfo { id: string; app: string; title: string; bundleId?: string; frontmost: boolean; bounds?: NormRect   /** true for a minimised window (listed after all visible windows); focusing it restores it. Absent/false = visible. */
  minimized?: boolean;
}
/** 3x3 snap grid: corners = quarters, edge-middles = halves, centre of grid = no snap (null). maximize/center kept for compatibility. */
export type SnapZone =
  | "left" | "right" | "top" | "bottom"
  | "top-left" | "top-right" | "bottom-left" | "bottom-right"
  | "maximize" | "center";
export type DesktopDirection = "left" | "right";

/** Master mode: off = everything disabled (tracking paused, camera released); idle = camera + hand model on but ONLY the shaka mode-switch gesture is active (nothing else reacts); normal = gesture shortcuts; window = Window Mode; cursor = Pointer (cursor) Mode. */
export type AppMode = "off" | "idle" | "normal" | "window" | "cursor";

/** Shaka-hold mode switching (works in every mode). progress 0..1 while the shaka is held; fired=true once when it completes. */
export interface ModeSwitchUpdate {
  progress: number;
  hand: { x: number; y: number } | null; // mirrored normalised coordinates like WindowUpdate.hand
  next: AppMode; // the mode the hold will switch to
  /** "cycle" = shaka (Normal -> Window -> Cursor -> Normal; wakes from idle); "idle" = sideways thumb (any active mode <-> idle, remembering the last active mode). */
  kind?: "cycle" | "idle";
  fired: boolean;
}
export type WindowPhase = "idle" | "selecting" | "grabbing" | "confirm_close" | "launcher" | "new_window" | "desktop";

/** Emitted every frame while Window Mode is on (vision -> HUD + controller). x,y normalized 0..1 screen, mirrored. */
export interface WindowUpdate {
  /** 0..1 while a pinch is being confirmed (idle/selecting), else absent/0. HUD draws a GRAB ring at the hand. */
  grabProgress?: number;
  phase: WindowPhase;
  /** selecting: index into the windows list supplied via engine.setWindowRects/ setWindowCount; -1 = no window under the hand cursor */
  selectedIndex: number;
  /** v3: smoothed hand cursor on the SCREEN (normalized 0..1), null when no hand / not selecting */
  cursor?: { x: number; y: number } | null;
  windowCount: number;
  /** 0..1 dwell progress for the current phase's commit action (focus / close / launch / new) */
  progress: number;
  /** grabbing: window offset from drag start, normalized screen fractions */
  dragDx: number;
  dragDy: number;
  snapZone: SnapZone | null;
  /** launcher: highlighted tile index (0..tileCount-1) */
  launcherIndex: number;
  tileCount: number;
  hand: Point3 | null; // anchor for HUD (mirrored)
  tracking: "live" | "coasting" | "lost";
  timestamp: number;
}

export type WindowCommand =
  | { type: "refresh_windows" } // controller -> list_windows, then engine.setWindowCount
  | { type: "focus"; index: number }
  | { type: "close" }
  | { type: "new_window" }
  | { type: "drag_begin"; index?: number } // index = window list index to grab (the selected window); omitted = frontmost visible window
  | { type: "drag_move"; dx: number; dy: number } // offset from drag start, normalized
  | { type: "drag_end"; snap: SnapZone | null }
  | { type: "launch"; index: number } // index into Settings.pinnedApps
  | { type: "switch_desktop"; direction: DesktopDirection }
  | { type: "mission_control"; kind: "all" | "app" };

export interface WindowCommands {
  list_windows(): Promise<WindowInfo[]>;
  focus_window(args: { id: string }): Promise<void>;
  close_window(): Promise<void>;
  new_window(): Promise<void>;
  begin_window_drag(args?: { id?: string }): Promise<void>; // id = exact window to move (from list_windows); omitted = frontmost visible window
  move_window_by(args: { dx: number; dy: number }): Promise<void>;
  end_window_drag(args: { snap: SnapZone | null }): Promise<void>;
  launch_app(args: { name: string }): Promise<void>; // unused for now (launcher removed)
  window_action(args: { action: WindowActionKind }): Promise<void>; // acts on the frontmost window
  get_app_mode(): Promise<AppMode>;
  set_app_mode(args: { mode: AppMode }): Promise<void>;
  switch_desktop(args: { direction: DesktopDirection }): Promise<void>; // Ctrl+Left / Ctrl+Right (Spaces)
  mission_control(args: { kind: "all" | "app" }): Promise<void>;
  get_window_mode(): Promise<boolean>;
  set_window_mode(args: { on: boolean }): Promise<void>;
}

/** Vision loop telemetry, emitted about once per second. */
export interface PerfStats { fps: number; inferMs: number; delegate: "GPU" | "CPU"; handFound: boolean; mode: "gesture" | "pointer" | "window" | "idle" }

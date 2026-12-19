import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import {
  EVENTS,
  type ActiveApp,
  type AppMode,
  type Commands,
  type PermissionStatus,
  type PointerCommands,
  type ProfileId,
  type WindowCommands,
  type WindowInfo,
} from "../contracts/gestures";

export interface ModeCommands {
  get_pointer_mode(): Promise<boolean>;
  set_pointer_mode(args: { on: boolean }): Promise<void>;
}

export type AllCommands = Commands & PointerCommands & ModeCommands & WindowCommands;

type CommandName = keyof AllCommands;
type CommandArgs<K extends CommandName> = Parameters<AllCommands[K]>;
type CommandResult<K extends CommandName> = Awaited<ReturnType<AllCommands[K]>>;

type EventHandler<T = unknown> = (payload: T) => void;

const DEV_BROADCAST_CHANNEL_NAME = "airdeck-dev-ipc-v1";

const localListeners = new Map<string, Set<EventHandler>>();
let devChannel: BroadcastChannel | null = null;

interface MockState {
  permissions: PermissionStatus;
  activeApp: ActiveApp;
  volume: number;
  micMuted: boolean;
  paused: boolean;
  idle: boolean;
  pointerMode: boolean;
  windowMode: boolean;
  windows: WindowInfo[];
}

const mockState: MockState = {
  permissions: {
    camera: "undetermined",
    accessibility: false,
  },
  activeApp: {
    name: "Keynote",
    bundleId: "com.apple.iWork.Keynote",
    profile: "presenter",
  },
  volume: 0.65,
  micMuted: false,
  paused: false,
  idle: false,
  pointerMode: false,
  windowMode: false,
  windows: [
    {
      id: "win-1",
      app: "Safari",
      title: "AirDeck — Documentation",
      bundleId: "com.apple.Safari",
      frontmost: true,
    },
    {
      id: "win-2",
      app: "Terminal",
      title: "zsh — jarvis_hand",
      bundleId: "com.apple.Terminal",
      frontmost: false,
    },
    {
      id: "win-3",
      app: "Finder",
      title: "Projects",
      bundleId: "com.apple.finder",
      frontmost: false,
    },
    {
      id: "win-4",
      app: "Notes",
      title: "Gesture Ideas",
      bundleId: "com.apple.Notes",
      frontmost: false,
    },
  ],
};

export function isTauriRuntime(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const win = window as unknown as Record<string, unknown>;
  return Boolean(win.__TAURI_INTERNALS__);
}

function dispatchLocalEvent(event: string, payload: unknown): void {
  const handlers = localListeners.get(event);
  if (!handlers) return;
  for (const handler of handlers) {
    try {
      handler(payload);
    } catch {
      // Keep remaining listeners isolated from individual callback errors
    }
  }
}

function getDevBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") {
    return null;
  }
  if (!devChannel) {
    devChannel = new BroadcastChannel(DEV_BROADCAST_CHANNEL_NAME);
    devChannel.onmessage = (msg: MessageEvent<{ event?: string; payload?: unknown }>) => {
      if (msg.data && typeof msg.data.event === "string") {
        dispatchLocalEvent(msg.data.event, msg.data.payload);
      }
    };
  }
  return devChannel;
}

function deriveMockAppMode(): AppMode {
  if (mockState.paused) return "off";
  if (mockState.idle) return "idle";
  if (mockState.windowMode) return "window";
  if (mockState.pointerMode) return "cursor";
  return "normal";
}

async function mockInvoke<K extends CommandName>(
  cmd: K,
  args?: CommandArgs<K>[0],
): Promise<CommandResult<K>> {
  switch (cmd) {
    case "get_permission_status":
      return { ...mockState.permissions } as CommandResult<K>;

    case "open_permission_settings": {
      const kind = (args as { kind: "camera" | "accessibility" } | undefined)?.kind;
      if (kind === "camera") {
        mockState.permissions = { ...mockState.permissions, camera: "granted" };
      } else if (kind === "accessibility") {
        mockState.permissions = { ...mockState.permissions, accessibility: true };
      }
      return undefined as CommandResult<K>;
    }

    case "get_active_app":
      return { ...mockState.activeApp } as CommandResult<K>;

    case "set_volume": {
      const raw = (args as { level: number } | undefined)?.level ?? mockState.volume;
      mockState.volume = Math.min(1, Math.max(0, raw));
      return mockState.volume as CommandResult<K>;
    }

    case "toggle_mic_mute":
      mockState.micMuted = !mockState.micMuted;
      return mockState.micMuted as CommandResult<K>;

    case "get_pointer_mode":
      return mockState.pointerMode as CommandResult<K>;

    case "set_pointer_mode": {
      const on = Boolean((args as { on: boolean } | undefined)?.on);
      mockState.pointerMode = on;
      if (on) {
        mockState.paused = false;
        mockState.idle = false;
        mockState.windowMode = false;
      }
      return undefined as CommandResult<K>;
    }

    case "get_window_mode":
      return mockState.windowMode as CommandResult<K>;

    case "set_window_mode": {
      const on = Boolean((args as { on: boolean } | undefined)?.on);
      mockState.windowMode = on;
      if (on) {
        mockState.paused = false;
        mockState.idle = false;
        mockState.pointerMode = false;
      }
      return undefined as CommandResult<K>;
    }

    case "get_app_mode":
      return deriveMockAppMode() as CommandResult<K>;

    case "set_app_mode": {
      const mode = (args as { mode: AppMode } | undefined)?.mode ?? "normal";
      mockState.paused = mode === "off";
      mockState.idle = mode === "idle";
      mockState.windowMode = mode === "window";
      mockState.pointerMode = mode === "cursor";
      dispatchLocalEvent(EVENTS.appMode, { mode });
      return undefined as CommandResult<K>;
    }

    case "list_windows":
      return mockState.windows.map((w) => ({ ...w })) as CommandResult<K>;

    case "focus_window": {
      const id = (args as { id: string } | undefined)?.id;
      if (id) {
        mockState.windows = mockState.windows.map((w) => ({
          ...w,
          frontmost: w.id === id,
        }));
      }
      return undefined as CommandResult<K>;
    }

    case "close_window":
    case "new_window":
    case "begin_window_drag":
    case "move_window_by":
    case "end_window_drag":
    case "launch_app":
    case "switch_desktop":
    case "window_action":
    case "mission_control":
    case "pointer_move":
    case "pointer_button":
    case "execute_action":
    case "set_hud_passthrough":
      return undefined as CommandResult<K>;
  }
}

export async function safeInvoke<K extends CommandName>(
  cmd: K,
  ...args: CommandArgs<K>
): Promise<CommandResult<K>> {
  const payload = args[0];
  if (isTauriRuntime()) {
    if (payload === undefined) {
      return (await invoke(cmd)) as CommandResult<K>;
    }
    return (await invoke(cmd, payload as Record<string, unknown>)) as CommandResult<K>;
  }
  return mockInvoke(cmd, payload);
}

/**
 * High-frequency events produced and consumed inside the SAME webview (vision controller -> HUD).
 * They bypass Tauri IPC (JSON serialize + Rust round trip, up to 60x/s) and are dispatched synchronously in-process.
 */
const IN_PROCESS_EVENTS = new Set<string>([
  "airdeck://gesture",
  "airdeck://continuous",
  "airdeck://pointer",
  "airdeck://window",
  "airdeck://window-command",
  "airdeck://window-list",
  "airdeck://pinned-apps",
  "airdeck://landmarks",
  "airdeck://perf",
  "airdeck://swipe-progress",
  "airdeck://mode-switch",
]);

export async function safeListen<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  if (isTauriRuntime() && !IN_PROCESS_EVENTS.has(event)) {
    const unlisten = await listen<T>(event, (ev) => {
      handler(ev.payload);
    });
    return unlisten;
  }

  getDevBroadcastChannel();
  let set = localListeners.get(event);
  if (!set) {
    set = new Set();
    localListeners.set(event, set);
  }
  const wrapped: EventHandler = (payload) => handler(payload as T);
  set.add(wrapped);

  return () => {
    const current = localListeners.get(event);
    if (!current) return;
    current.delete(wrapped);
    if (current.size === 0) {
      localListeners.delete(event);
    }
  };
}

export async function safeEmit<T>(event: string, payload: T): Promise<void> {
  if (isTauriRuntime() && IN_PROCESS_EVENTS.has(event)) {
    dispatchLocalEvent(event, payload);
    return;
  }
  if (isTauriRuntime()) {
    await emit(event, payload);
    return;
  }

  dispatchLocalEvent(event, payload);
  const channel = getDevBroadcastChannel();
  if (channel) {
    channel.postMessage({ event, payload });
  }
}

export function setMockActiveProfile(profile: ProfileId, app: string): void {
  mockState.activeApp = {
    name: app,
    bundleId: `mock.app.${profile}`,
    profile,
  };
}

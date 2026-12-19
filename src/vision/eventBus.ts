import type {
  ContinuousChannelUpdate,
  GestureEvent,
  GestureState,
  Landmarks21,
  PerfStats,
  PointerUpdate,
  WindowCommand,
  WindowUpdate,
} from "../contracts/gestures";
import type { ModeSwitchDetection } from "./modeSwitch";
import type { PointerCommand } from "./pointer";
import type { RawPose } from "./poseClassifier";

export interface VisionFrameEvent {
  landmarks: Landmarks21 | null;
  pose: RawPose | null;
  state: GestureState;
  timestamp: number;
}

export interface VisionEventMap {
  gesture: GestureEvent;
  continuous: ContinuousChannelUpdate;
  frame: VisionFrameEvent;
  pause: { paused: boolean };
  error: { error: Error };
  pointer: PointerUpdate;
  pointerCommand: PointerCommand;
  window: WindowUpdate;
  windowCommand: WindowCommand;
  perf: PerfStats;
  swipeProgress: { direction: "left" | "right" | null; progress: number };
  modeSwitch: ModeSwitchDetection;
}

export type VisionEventName = keyof VisionEventMap;
export type VisionEventListener<K extends VisionEventName> = (payload: VisionEventMap[K]) => void;

export interface VisionEventBus {
  on<K extends VisionEventName>(event: K, listener: VisionEventListener<K>): () => void;
  once<K extends VisionEventName>(event: K, listener: VisionEventListener<K>): () => void;
  off<K extends VisionEventName>(event: K, listener: VisionEventListener<K>): void;
  emit<K extends VisionEventName>(event: K, payload: VisionEventMap[K]): void;
  listenerCount(event: VisionEventName): number;
  clear(): void;
}

/**
 * Tiny zero-dependency typed event bus for AirDeck vision outputs.
 */
export function createVisionEventBus(): VisionEventBus {
  const listeners: {
    [K in VisionEventName]: Set<VisionEventListener<K>>;
  } = {
    gesture: new Set(),
    continuous: new Set(),
    frame: new Set(),
    pause: new Set(),
    error: new Set(),
    pointer: new Set(),
    pointerCommand: new Set(),
    window: new Set(),
    windowCommand: new Set(),
    perf: new Set(),
    swipeProgress: new Set(),
    modeSwitch: new Set(),
  };

  function on<K extends VisionEventName>(
    event: K,
    listener: VisionEventListener<K>,
  ): () => void {
    listeners[event].add(listener);
    return () => {
      off(event, listener);
    };
  }

  function once<K extends VisionEventName>(
    event: K,
    listener: VisionEventListener<K>,
  ): () => void {
    const wrapped: VisionEventListener<K> = (payload) => {
      off(event, wrapped);
      listener(payload);
    };
    return on(event, wrapped);
  }

  function off<K extends VisionEventName>(
    event: K,
    listener: VisionEventListener<K>,
  ): void {
    listeners[event].delete(listener);
  }

  function emit<K extends VisionEventName>(event: K, payload: VisionEventMap[K]): void {
    const set = listeners[event];
    if (set.size === 0) return;
    if (set.size === 1) {
      const only = set.values().next().value as VisionEventListener<K>;
      only(payload);
      return;
    }
    // Snapshot so listeners unsubscribing during emit do not disturb iteration
    const snapshot = Array.from(set);
    for (const listener of snapshot) {
      listener(payload);
    }
  }

  function listenerCount(event: VisionEventName): number {
    return listeners[event].size;
  }

  function clear(): void {
    listeners.gesture.clear();
    listeners.continuous.clear();
    listeners.frame.clear();
    listeners.pause.clear();
    listeners.error.clear();
    listeners.pointer.clear();
    listeners.pointerCommand.clear();
    listeners.window.clear();
    listeners.windowCommand.clear();
    listeners.perf.clear();
    listeners.swipeProgress.clear();
    listeners.modeSwitch.clear();
  }

  return { on, once, off, emit, listenerCount, clear };
}

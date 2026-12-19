import { useCallback, useEffect, useState } from "react";
import type { VisionPipeline } from "./pipeline";

export interface UseVisionPauseResult {
  paused: boolean;
  pause: () => void;
  resume: () => Promise<void>;
  toggle: () => Promise<void>;
}

/**
 * React hook for pausing and resuming a VisionPipeline (webcam tracks stop on pause).
 */
export function useVisionPause(pipeline: VisionPipeline | null): UseVisionPauseResult {
  const [paused, setPaused] = useState<boolean>(() => pipeline?.isPaused() ?? false);

  useEffect(() => {
    if (!pipeline) {
      setPaused(false);
      return;
    }
    setPaused(pipeline.isPaused());
    return pipeline.events.on("pause", ({ paused: next }) => {
      setPaused(next);
    });
  }, [pipeline]);

  const pause = useCallback(() => {
    pipeline?.pause();
  }, [pipeline]);

  const resume = useCallback(async () => {
    if (!pipeline) return;
    await pipeline.resume();
  }, [pipeline]);

  const toggle = useCallback(async () => {
    if (!pipeline) return;
    await pipeline.setPaused(!pipeline.isPaused());
  }, [pipeline]);

  return { paused, pause, resume, toggle };
}

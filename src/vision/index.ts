/**
 * AirDeck Vision & Anti-False-Trigger Engine public API.
 */

export {
  DEFAULT_ONE_EURO_CONFIG,
  LandmarkOneEuroFilter,
  OneEuroFilter,
  type OneEuroConfig,
} from "./oneEuro";

export {
  classifyPose,
  dist2D,
  getFingerStates,
  getHandSize,
  getPinchMidpoint,
  getPinchRatio,
  isInMouthZone,
  isPalmFacingCamera,
  POSE_THRESHOLDS,
  type ClassifyPoseOptions,
  type FingerStates,
  type RawPose,
} from "./poseClassifier";

export {
  createGestureEngine,
  createVolumeDispatchThrottle,
  DEFAULT_BINDINGS,
  DEFAULT_SETTINGS,
  GestureStateMachine,
  STATE_MACHINE_THRESHOLDS,
  type FrameMeta,
  type GestureEngine,
  type GestureEngineConfig,
  type ProcessResult,
  type VolumeDispatchThrottle,
} from "./stateMachine";

export {
  createVisionEventBus,
  type VisionEventBus,
  type VisionEventListener,
  type VisionEventMap,
  type VisionEventName,
  type VisionFrameEvent,
} from "./eventBus";

export {
  bindPauseHook,
  createVisionPipeline,
  DEFAULT_VISION_PIPELINE_CONFIG,
  type HandLandmarkerDetection,
  type HandLandmarkerLike,
  type LandmarkerInitParams,
  type MediaStreamLike,
  type MediaTrackLike,
  type VideoElementLike,
  type VisionPipeline,
  type VisionPipelineConfig,
  type VisionPipelineDeps,
} from "./pipeline";

export { useVisionPause, type UseVisionPauseResult } from "./useVisionPause";
export * from "./pointer";
export * from "./windowMode";

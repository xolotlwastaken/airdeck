# AirDeck Iron Man HUD (`src/hud`)

Full-screen transparent 60fps Canvas 2D overlay (`pointer-events: none`, `focus: false`) driven by `requestAnimationFrame`. Renders zero pixels at `IDLE` (unless `Settings.debugHud` is enabled and live 21-point hand landmarks are streaming).

## Subscribed Tauri Events

### Frozen Contract Events (`src/contracts/gestures.ts` `EVENTS`)

| Event Name | Payload Type | HUD Behavior |
|---|---|---|
| `airdeck://gesture` | `GestureEvent` | Drives `DWELLING` (0→360° glowing cyan/amber progress arc around gesture icon at `anchor`), `TRIGGERED` (radial shockwave pulse + icon + action label fading out over `800ms`), `CONTINUOUS_ACTIVE`, `COOLDOWN`, and `IDLE`. |
| `airdeck://continuous` | `ContinuousChannelUpdate` | Updates live radial volume arc gauge (`channel: "volume"`, `0..1` → `%`) or scroll velocity gauge (`channel: "scroll"`, `-1..1`). `active: false` returns HUD to `IDLE`. |
| `airdeck://tracking` | `{ paused: boolean }` | When `paused: true`, clears all active visuals and debug skeleton so the HUD is completely transparent. |
| `airdeck://settings` | `Settings` | Toggles `Settings.debugHud` (Stark corner 21-landmark skeleton). Initial state is hydrated from `localStorage` (`airdeck:settings:v1`). |
| `airdeck://hud` | `HudVisualState` | Optional direct `HudVisualState` override if emitted by the orchestrator. |
| `airdeck://window-mode` | `{ window: boolean }` | Toggles Window Mode HUD and flashes the `WINDOW MODE ON` / `WINDOW MODE OFF` badge (`800ms` fade). |
| `airdeck://window` | `WindowUpdate` | Drives Window Mode overlays (`selecting`, `grabbing`, `confirm_close`, `launcher`, `new_window`, hand reticle, and `50%` coasting alpha). |

### Extra Events to Wire in Vision / Orchestrator

| Event Name | Payload Type | Description |
|---|---|---|
| `airdeck://landmarks` | `Landmarks21 \| null` | Emitted by the vision pipeline (e.g., throttled to camera FPS, only needed while `Settings.debugHud === true` or on hand loss as `null`). Coordinates must be normalized `0..1` (mirrored `x`, matching `docs/STATE_MACHINE.md`). Rendered in the bottom-right Stark Optics corner skeleton (`248×186`) using the canonical 21-edge MediaPipe hand topology (`HAND_CONNECTIONS`). |
| `airdeck://window-list` | `WindowInfo[]` | Emitted by the orchestrator after `list_windows()` (e.g. on `refresh_windows` or `selecting` entry). Used by the top-center glass switcher bar; highlighted card follows `WindowUpdate.selectedIndex`. Constant exported from `src/hud/windowHudState.ts` as `WINDOW_LIST_EVENT`. |
| `airdeck://pinned-apps` | `string[]` | Emitted by the orchestrator/settings store (max 8 app names; also hydrated from `Settings.pinnedApps`). Populates the 4×2 centered app launcher grid in `launcher` phase. Constant exported from `src/hud/windowHudState.ts` as `PINNED_APPS_EVENT`. |
| `airdeck://window-command` | `WindowCommand` | Optional command mirror from the orchestrator/vision bus. Triggers `800ms` flash badges for `new_window` (`NEW WINDOW`) and `mission_control` (`MISSION CONTROL` / `APP EXPOSÉ`), and `300ms` desktop pill chevron flashes on `switch_desktop`. Constant exported from `src/hud/windowHudState.ts` as `WINDOW_COMMAND_EVENT`. |
| `airdeck://swipe-progress` | `{ direction: "left" \| "right" \| null; progress: number }` | In-process swipe candidate progress (`0..1`) emitted while a two-finger (`selecting`) or three-finger (`desktop`) swipe is registering. Draws a growing directional arrow/chevron fill on the matching side of the switcher bar or desktop pill, fading out over `200ms` after `direction: null`. Constant exported from `src/hud/windowHudState.ts` as `SWIPE_PROGRESS_EVENT`. |

> Constants exported from `src/hud/hudState.ts` (`LANDMARKS_EVENT`) and `src/hud/windowHudState.ts` (`WINDOW_LIST_EVENT`, `PINNED_APPS_EVENT`, `WINDOW_COMMAND_EVENT`, `SWIPE_PROGRESS_EVENT`).

## Visual Timings (`docs/STATE_MACHINE.md`)

- **IDLE**: Canvas cleared (`clearRect`), zero pixels rendered.
- **DWELLING**: Progress arc fills `0° → 360°` at `anchor` (clamped inside screen safe padding).
- **TRIGGERED**: Expanding radial shockwave pulse + icon + action label (`MIC MUTED`, `NEXT SLIDE`, `PREV SLIDE`, `PLAY/PAUSE`, `SKIP +10s`, `SKIP -10s`, etc.) fades out over `800ms` (`TRIGGER_FADE_MS = 800`), preserved cleanly even if `COOLDOWN` arrives on the following frame.
- **CONTINUOUS_ACTIVE**: Radial 270° volume arc gauge with live integer `%`, or directional scroll velocity arc.

## Standalone Browser Preview (`vite dev`)

Outside Tauri (`window.__TAURI_INTERNALS__` absent), `safeListen` / `safeEmit` fall back to `BroadcastChannel("airdeck-dev-ipc-v1")`:
- Open `/settings.html` and `/hud.html` in two browser tabs to test live Settings persistence, Debug HUD toggle, and HUD Test Triggers.
- Open `/hud.html?demo=1` for an automated looping showcase of `DWELLING`, `TRIGGERED`, `CONTINUOUS_ACTIVE` volume gauge, and the 21-landmark Stark debug skeleton.

<p align="center">
  <img src="docs/assets/banner.svg" alt="AirDeck - control your Mac with your bare hands" width="100%">
</p>

<p align="center">
  <b>Switch windows, snap them, minimise them, drive the cursor and trigger shortcuts with nothing but your webcam and your hand.</b>
</p>

<p align="center">
  <img alt="Platform: macOS" src="https://img.shields.io/badge/platform-macOS-0b2536?logo=apple&logoColor=white">
  <img alt="Tauri v2" src="https://img.shields.io/badge/Tauri-v2-0b2536?logo=tauri&logoColor=22d3ee">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-0b2536?logo=react&logoColor=22d3ee">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-6-0b2536?logo=typescript&logoColor=22d3ee">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-native%20macOS-0b2536?logo=rust&logoColor=white">
  <img alt="On-device" src="https://img.shields.io/badge/vision-100%25%20on--device-0b2536">
</p>

---

AirDeck is a small desktop utility that turns your webcam into an input device. A translucent, click-through HUD
draws your tracked hand over the screen while you work. Hold a pose, swipe, pinch or point, and AirDeck drives your
Mac: it switches, grabs, snaps and minimises windows, moves between desktops, controls media, or becomes your mouse.

- **Private by design.** Hand tracking runs locally with Google's MediaPipe `HandLandmarker`. The model and WebAssembly
  runtime ship inside the app, camera frames never leave your machine, and there is no cloud, account or telemetry.
- **Window management with your hands.** A two-finger swipe picks a window, a pinch grabs it and a 3x3 grid snaps it.
- **Five modes** you can change from Settings, the menu bar, a shortcut or a hand gesture.
- **A kill switch.** `Cmd+Shift+G` stops every camera track, so the camera light goes off.

> **Status:** an early, hand-tuned project. It has been exercised on one MacBook with a built-in webcam. Expect to adjust
> the sensitivity sliders for your lighting and camera. macOS is the primary (and currently only functional) target.

## Contents

[Modes](#modes) · [Gestures](#gestures) · [Shortcuts](#keyboard-shortcuts) · [Requirements](#requirements) · [Run it](#run-it) · [Settings](#settings) · [How it works](#how-it-works) · [Development](#development) · [Limitations](#limitations) · [Credits](#credits)

## Modes

| Mode | What it does |
|---|---|
| **Off** | Everything disabled and the camera released. Wake it with `Cmd+Shift+G`, Settings or the menu. |
| **Idle** | Camera on, but *only* the two mode-switch gestures are watched. Nothing else reacts. Runs at about 10 fps to save power. |
| **Normal** | Hand shortcuts for media, volume, mic mute and scrolling, with per-app profiles. |
| **Window** | Hand-driven window manager: switch, grab, snap, minimise, new window, change desktop, Mission Control. |
| **Cursor** | *Experimental.* Your hand is the mouse, plus close / maximise / minimise on the selected window. |

## Gestures

Every hold gesture shows a progress ring at your hand, and opening or changing your hand before the ring completes
cancels it. Hands are drawn as the skeleton the app sees: **bright bones are extended fingers, dim stubs are curled**,
arrows show motion and a ring means *hold*.

### Switch modes (works everywhere, including Idle)

<table>
<tr>
<td align="center"><img src="docs/assets/gestures/shaka.svg" width="200" alt="Shaka: thumb and pinky out, hold 1.2 seconds to switch mode"></td>
<td align="center"><img src="docs/assets/gestures/thumb-sideways.svg" width="200" alt="Fist with the thumb pointing sideways, hold 1.2 seconds to toggle idle"></td>
</tr>
</table>

- **Shaka** (thumb and pinky out), hold 1.2 s: cycles **Normal → Window → Cursor → Normal**. From Idle it wakes you
  into the mode you were last in.
- **Thumb sideways** (fist with the thumb pointing left or right), hold 1.2 s: toggles **Idle** on and off, and returns
  to the mode you left.

A held pose fires once, then needs a short rest before it can fire again, so you will not flip modes by accident.

### Normal mode

<table>
<tr>
<td align="center"><img src="docs/assets/gestures/open-palm.svg" width="200" alt="Open palm, hold to play or pause"></td>
<td align="center"><img src="docs/assets/gestures/swipe.svg" width="200" alt="Open palm swiping left or right"></td>
<td align="center"><img src="docs/assets/gestures/pinch-volume.svg" width="200" alt="Pinch and move up or down for volume"></td>
<td align="center"><img src="docs/assets/gestures/fist-mute.svg" width="200" alt="Fist, hold to mute the microphone"></td>
<td align="center"><img src="docs/assets/gestures/peace-scroll.svg" width="200" alt="Peace sign moving up or down to scroll"></td>
</tr>
</table>

| Gesture | Action |
|---|---|
| Open palm, hold | Play / pause |
| Swipe left / right | Previous / next slide, or skip back / forward 10 s in media apps |
| Pinch and move up / down | Volume (continuous) |
| Fist (or index finger to your lips), hold | Toggle microphone mute |
| Peace sign and move up / down | Scroll (continuous) |

AirDeck detects the frontmost app and switches between **presenter**, **media**, **reading** and **default** profiles,
which changes what the swipes do.

### Window mode

<table>
<tr>
<td align="center"><img src="docs/assets/gestures/two-fingers.svg" width="200" alt="Two fingers swiping left and right to pick a window"></td>
<td align="center"><img src="docs/assets/gestures/pinch-grab.svg" width="200" alt="Pinch and drag to grab and snap a window"></td>
<td align="center"><img src="docs/assets/gestures/fist-minimise.svg" width="200" alt="Fist, hold to minimise the window"></td>
</tr>
<tr>
<td align="center"><img src="docs/assets/gestures/thumbs-up.svg" width="200" alt="Upright thumbs up, hold for a new window"></td>
<td align="center"><img src="docs/assets/gestures/three-fingers.svg" width="200" alt="Three fingers swiping to switch desktop"></td>
<td align="center"><img src="docs/assets/gestures/palm-mission-control.svg" width="200" alt="Open palm swiping up or down for Mission Control"></td>
</tr>
</table>

| Gesture | Action |
|---|---|
| **Two fingers** (index + middle), hold about 0.25 s | Opens the window switcher. Swipe left / right to step through your windows, **lower your fingers to select**. Step back to the first slot to cancel. Minimised windows appear at the end, dimmed. |
| **Pinch**, hold 0.25 s, then move | Grabs the selected window and moves it. Where your hand is on a **3x3 grid** when you let go decides the snap (below). |
| **Fist**, hold 1.2 s | Minimises the frontmost window. Open your hand before the ring completes to cancel. Bring it back from the switcher. |
| **Thumbs up** (upright), hold 0.9 s | New window in the frontmost app. |
| **Three fingers**, then swipe left / right | Move to the previous / next desktop (Space). |
| **Open palm**, swipe up / down | Mission Control (up) or App Exposé (down). |

**Snap grid** (where your hand is on screen when you release the pinch):

| | left | middle | right |
|---|---|---|---|
| **top** | top-left quarter | top half | top-right quarter |
| **middle** | left half | **maximise** | right half |
| **bottom** | bottom-left quarter | bottom half | bottom-right quarter |

While you drag, a faint grid, the active cell and a preview of the resulting window appear on screen. The swipe
detector ignores the return stroke, so bringing your hand back does not step the other way, and the
**swipe sensitivity** slider in Settings tunes how easy a swipe is to trigger.

### Cursor mode (experimental)

<table>
<tr>
<td align="center"><img src="docs/assets/gestures/cursor-l.svg" width="200" alt="L shape with thumb and index apart, the cursor sits between them"></td>
<td align="center"><img src="docs/assets/gestures/cursor-pinch.svg" width="200" alt="Pinch to click, hold to drag"></td>
<td align="center"><img src="docs/assets/gestures/cursor-close.svg" width="200" alt="After a click, fist held closes the window"></td>
<td align="center"><img src="docs/assets/gestures/cursor-maximise.svg" width="200" alt="After a click, open palm held maximises the window"></td>
<td align="center"><img src="docs/assets/gestures/cursor-minimise.svg" width="200" alt="After a click, two fingers held minimises the window"></td>
</tr>
</table>

| Gesture | Action |
|---|---|
| **L-shape** (thumb and index apart), move your hand | Moves the cursor. It tracks the **midpoint of thumb and index**, so it stays put when you pinch. |
| **Pinch** | Click. Hold the pinch to drag. |
| After a plain click: **fist**, hold 0.8 s | Close the clicked window (presses its red button). |
| After a plain click: **open palm**, hold 0.5 s | Maximise it to fill the usable screen (not macOS full screen). |
| After a plain click: **two fingers**, hold 0.5 s | Minimise it. |

The window actions only arm for 2.5 s after a *click*, never after a drag, so letting go of a dragged window with an
open hand will not maximise it. Near the screen edges the cursor snaps to the exact edge, so the menu bar, an
auto-hiding Dock and hot corners are easy to reach.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Cmd+Shift+G` | Everything off / back on (camera released while off) |
| `Cmd+Shift+W` | Window mode on / off |
| `Cmd+Shift+M` | Cursor mode on / off |

The menu-bar icon offers the same five modes with a check mark on the active one, and the **Settings** window has a
segmented Mode control at the top.

## Requirements

- **macOS** (developed on Apple Silicon). Windows and Linux are not supported: window and cursor control use native
  macOS Accessibility and CoreGraphics APIs.
- A webcam, and a hand that is well lit and in frame.
- Permissions, requested on first use: **Camera**, **Accessibility** (moving, raising and closing windows, pressing the
  cursor), and **Automation / System Events** for a few fallbacks. **Screen Recording** is optional and only makes window
  titles more reliable.
- For three-finger desktop switching, enable *Move left / right a space* under **System Settings → Keyboard → Keyboard
  Shortcuts → Mission Control** (on by default).
- To build from source: **Node.js 22.12+** (the test runner needs it) and a **stable Rust toolchain** ([rustup](https://rustup.rs)).

## Run it

```bash
git clone https://github.com/xolotlwastaken/airdeck.git
cd airdeck
npm install

npm run tauri dev      # development app with hot reload
npm run tauri build    # release bundle (.app and .dmg) in src-tauri/target/release/bundle
```

macOS asks for Camera and Accessibility access on first launch. If you run the dev build from a terminal, you may need to
grant the permissions to that terminal app as well. When you move between a dev build and an installed copy, quit one before starting the
other, because they share the same global shortcuts.

## Settings

The Settings window (opens at launch, and from the menu-bar icon) has:

- the **Mode** control (Off / Idle / Normal / Window / Cursor) and a reminder of every gesture,
- **swipe sensitivity** for the window and desktop swipes, and **pointer smoothing** for Cursor mode,
- per-gesture on/off toggles, a dwell-time scale for Normal mode, and a **debug HUD** that shows the live hand skeleton.

## How it works

```
 webcam ──► MediaPipe HandLandmarker (local model, WASM) ──► 21 landmarks per frame
                                  │
        ┌─────────────────────────┴─────────────────────────┐
        ▼                         ▼                         ▼
 gesture state machine      window-mode engine         pointer engine        + mode-switch
 (Normal mode)              (switcher, grab, snap)     (Cursor mode)           detectors
        └─────────────────────────┬─────────────────────────┘
                                  ▼
              controller (React/TS)  ──►  Tauri commands  ──►  Rust: enigo + macOS AX / CoreGraphics
                                  └──►  transparent click-through HUD overlay (canvas)
```

- **Vision** (`src/vision`): One-Euro filtering, a pose classifier and three pure, deterministic engines driven by
  per-frame landmarks. Because they are pure functions of landmarks and timestamps, every threshold is unit-tested with
  synthetic hands.
- **Backend** (`src-tauri`): Tauri v2 shell with a tray icon, global shortcuts and native window control through the
  macOS Accessibility API (`AXUIElement`), `CGWindowList` and `NSWorkspace`, so dragging stays smooth.
- **HUD** (`src/hud`): a full-screen transparent overlay that is click-through, so it never steals input.
- **Specs** live in [`docs/STATE_MACHINE.md`](docs/STATE_MACHINE.md). It is a running log: later sections supersede
  earlier ones.

## Development

```bash
npm run typecheck                      # tsc --noEmit
npm test                               # vitest (vision engines, HUD state, settings)
( cd src-tauri && cargo test && cargo clippy --all-targets -- -D warnings )
./scripts/verify.sh                    # cargo check + typecheck + tests;  --build also bundles the app
node scripts/render-readme-assets.mjs  # regenerates the banner and gesture illustrations in docs/assets
```

The hand illustrations in this README are generated by `scripts/render-readme-assets.mjs`; edit it and re-run to change them.

## Limitations

- Tuned and tested on a single laptop webcam. Different cameras, lighting and hand sizes will need slider tweaks.
- Tracking is single-hand. Fast motion or a very low hand can lose the track; the engines coast briefly and release
  safely (mouse buttons are always released when the hand is lost).
- Cursor mode is experimental. A pinch sends a real click, so click on a title bar or empty area before using a window
  action.
- Close, minimise and maximise rely on the target app exposing standard Accessibility buttons.
- No license has been chosen yet, so all rights are reserved by default. Open an issue if you would like to use it.

## Credits

Built with [Tauri](https://tauri.app), [React](https://react.dev), [Vite](https://vite.dev),
[Tailwind CSS](https://tailwindcss.com) and [enigo](https://github.com/enigo-rs/enigo). Hand tracking uses Google's
[MediaPipe](https://ai.google.dev/edge/mediapipe) `HandLandmarker` model and Tasks Vision runtime (Apache-2.0).

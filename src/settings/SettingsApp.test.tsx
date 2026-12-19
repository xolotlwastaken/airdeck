import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  APP_MODE_OPTIONS,
  SettingsApp,
  flagsFromAppMode,
  formatPerfStatus,
} from "./SettingsApp";

describe("SettingsApp Mode control", () => {
  it("renders a prominent segmented Mode control (Off / Idle / Normal / Window / Cursor) at the top with help lines and shortcuts", () => {
    const html = renderToStaticMarkup(<SettingsApp />);

    const modeIdx = html.indexOf('role="radiogroup"');
    const windowIdx = html.indexOf("Window Mode");
    expect(modeIdx).toBeGreaterThan(-1);
    expect(modeIdx).toBeLessThan(windowIdx);

    expect(html).toContain("Off");
    expect(html).toContain("Idle");
    expect(html).toContain("Normal");
    expect(html).toContain("Window");
    expect(html).toContain("Cursor");

    expect(html).toContain("everything disabled and the camera is released");
    expect(html).toContain("Camera on, but only the shaka switch gesture is active - nothing else reacts.");
    expect(html).toContain("hand-gesture shortcuts (media, volume, etc.)");
    expect(html).toContain("switch, grab, minimise and open windows");
    expect(html).toContain("experimental, hand moves the mouse");

    expect(html).toContain("Cmd+Shift+G");
    expect(html).toContain("Cmd+Shift+W");
    expect(html).toContain("Cmd+Shift+M");
  });

  it("derives paused, windowMode, and pointerMode flags from AppMode without disagreement", () => {
    expect(APP_MODE_OPTIONS.map((o) => o.mode)).toEqual([
      "off",
      "idle",
      "normal",
      "window",
      "cursor",
    ]);
    expect(flagsFromAppMode("off")).toEqual({
      paused: true,
      windowMode: false,
      pointerMode: false,
    });
    expect(flagsFromAppMode("idle")).toEqual({
      paused: false,
      windowMode: false,
      pointerMode: false,
    });
    expect(flagsFromAppMode("normal")).toEqual({
      paused: false,
      windowMode: false,
      pointerMode: false,
    });
    expect(flagsFromAppMode("window")).toEqual({
      paused: false,
      windowMode: true,
      pointerMode: false,
    });
    expect(flagsFromAppMode("cursor")).toEqual({
      paused: false,
      windowMode: false,
      pointerMode: true,
    });
  });
});

describe("SettingsApp Pointer smoothing control", () => {
  it("renders the Pointer smoothing slider with 0..1 range, step 0.05, default 0.5, labels, and helper copy", () => {
    const html = renderToStaticMarkup(<SettingsApp />);

    expect(html).toContain("Pointer smoothing");
    expect(html).toContain('id="pointer-smoothing-slider"');
    expect(html).toContain('min="0"');
    expect(html).toContain('max="1"');
    expect(html).toContain('step="0.05"');
    expect(html).toContain('value="0.5"');
    expect(html).toContain("Responsive");
    expect(html).toContain("Stable");
    expect(html).toContain("Raise if the cursor shakes; lower if it feels laggy");
  });

  it("renders prominent Window Mode card above Pointer Mode with v7 legend, desktop shortcut note, permissions note, and no pinned apps editor", () => {
    const html = renderToStaticMarkup(<SettingsApp />);

    const windowIdx = html.indexOf("Window Mode");
    const pointerIdx = html.indexOf("Experimental: cursor control");
    expect(windowIdx).toBeGreaterThan(-1);
    expect(pointerIdx).toBeGreaterThan(windowIdx);

    expect(html).toContain("Cmd+Shift+W");
    expect(html).toContain(
      "two fingers + swipe = choose window, lower fingers to select (swipe back to first = cancel)",
    );
    expect(html).toContain(
      "Minimised windows appear at the end of the switcher; select one to restore it.",
    );
    expect(html).toContain(
      "pinch + move = grab the selected window, snap by where your hand is on a 3x3 grid (corners = quarter, edge middles = half, centre = free)",
    );
    expect(html).toContain("fist hold 1.2 s = minimise window (open hand cancels; restore it from the two-finger switcher)");
    expect(html).toContain("thumbs-up hold 0.9 s = new window");
    expect(html).toContain("three fingers + swipe left/right = switch desktop");
    expect(html).toContain("open-palm swipe up/down = Mission Control / App Exposé");
    expect(html).toContain(
      "Shaka (thumb + pinky) hold 1.2 s = switch mode: Normal -&gt; Window -&gt; Cursor",
    );
    expect(html).toContain(
      "Thumb sideways (fist, thumb pointing left or right) hold 1.2 s = Idle on/off (returns to the mode you were in)",
    );
    expect(html).not.toContain("point+move");
    expect(html.toLowerCase()).not.toContain("index finger");
    expect(html.toLowerCase()).not.toContain("app launcher");
    expect(html.toLowerCase()).not.toContain("three-finger apps");

    expect(html).toContain("Live status:");
    expect(html).toContain("Open the HUD overlay for live stats");

    expect(html).not.toContain("Pinned apps");
    expect(html).not.toContain("Add app name");
    expect(html).toContain("Move left/right a space");
    expect(html).toContain(
      "System Settings &gt; Keyboard &gt; Keyboard Shortcuts &gt; Mission Control",
    );
    expect(html).toContain("Accessibility");
    expect(html).toContain("Automation");
    expect(html).toContain(
      "Click (pinch), then: fist hold = close, open palm hold = maximise, two fingers hold = minimise",
    );
  });

  it("renders the Swipe sensitivity slider in the Window Mode card with 0..1 range, step 0.05, default 0.7, labels, and helper copy", () => {
    const html = renderToStaticMarkup(<SettingsApp />);

    const windowIdx = html.indexOf("Window Mode");
    const pointerIdx = html.indexOf("Experimental: cursor control");
    const sliderIdx = html.indexOf('id="swipe-sensitivity-slider"');

    expect(sliderIdx).toBeGreaterThan(windowIdx);
    expect(sliderIdx).toBeLessThan(pointerIdx);

    expect(html).toContain("Swipe sensitivity");
    expect(html).toContain('min="0"');
    expect(html).toContain('max="1"');
    expect(html).toContain('step="0.05"');
    expect(html).toContain('value="0.7"');
    expect(html).toContain("0.70");
    expect(html).toContain("Needs bigger swipe");
    expect(html).toContain("Default 0.70");
    expect(html).toContain("Easier swipe");
    expect(html).toContain(
      "Raise it if swipes do not register; lower it if the window selection jumps by itself",
    );
  });

  it("formats live perf stats when available and falls back when null", () => {
    expect(formatPerfStatus(null)).toBe("Open the HUD overlay for live stats");
    expect(
      formatPerfStatus({
        fps: 29.6,
        inferMs: 11.4,
        delegate: "GPU",
        handFound: true,
        mode: "window",
      }),
    ).toBe("30 fps · 11 ms (GPU) · hand · window");
  });
});

/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { EVENTS } from "../../src/contracts/gestures";
import tsContract from "../../src/contracts/gestures.ts?raw";
import rsContract from "../../src-tauri/src/contracts.rs?raw";

function toScreamingSnake(pascal: string): string {
  return pascal
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([a-zA-Z])(\d+)/g, "$1_$2")
    .toUpperCase();
}

describe("frozen TS <-> Rust IPC contract parity", () => {
  it("keeps ActionId variants aligned between gestures.ts and contracts.rs", () => {
    const tsMatch = tsContract.match(/export type ActionId =([\s\S]*?);/);
    expect(tsMatch).not.toBeNull();
    const tsActions = [...tsMatch![1].matchAll(/"([A-Z0-9_]+)"/g)].map((m) => m[1]);

    const rsMatch = rsContract.match(/pub enum ActionId \{([\s\S]*?)\}/);
    expect(rsMatch).not.toBeNull();
    const rsActions = [...rsMatch![1].matchAll(/^\s*([A-Z][A-Za-z0-9]+),/gm)].map((m) =>
      toScreamingSnake(m[1])
    );

    expect(rsActions).toEqual(tsActions);
  });

  it("keeps ProfileId variants aligned between gestures.ts and contracts.rs", () => {
    const tsMatch = tsContract.match(/export type ProfileId =([\s\S]*?);/);
    expect(tsMatch).not.toBeNull();
    const tsProfiles = [...tsMatch![1].matchAll(/"([a-z]+)"/g)].map((m) => m[1]);

    const rsMatch = rsContract.match(/pub enum ProfileId \{([\s\S]*?)\}/);
    expect(rsMatch).not.toBeNull();
    const rsProfiles = [...rsMatch![1].matchAll(/^\s*([A-Z][A-Za-z]+),/gm)].map((m) =>
      m[1].toLowerCase()
    );

    expect(rsProfiles).toEqual(tsProfiles);
  });

  it("exposes all expected airdeck:// event names", () => {
    expect(EVENTS.gesture).toBe("airdeck://gesture");
    expect(EVENTS.continuous).toBe("airdeck://continuous");
    expect(EVENTS.hud).toBe("airdeck://hud");
    expect(EVENTS.profile).toBe("airdeck://profile");
    expect(EVENTS.tracking).toBe("airdeck://tracking");
    expect(EVENTS.settings).toBe("airdeck://settings");
  });
});

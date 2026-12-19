import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { HudApp } from "./HudApp";
import { startController } from "../app/controller";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <HudApp />
  </StrictMode>,
);

// Vision runs in the always-visible HUD webview (hidden windows get throttled).
startController().catch((e) => console.error("AirDeck controller failed to start", e));

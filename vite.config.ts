import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    rollupOptions: {
      input: { hud: resolve(__dirname, "hud.html"), settings: resolve(__dirname, "settings.html"), main: resolve(__dirname, "index.html") },
    },
  },
});

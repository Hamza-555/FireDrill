import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Read .env from the repo root so there's one credentials file, not two.
  envDir: path.resolve(__dirname, "../.."),
  // SECURITY: only VITE_-prefixed vars are exposed to the browser bundle.
  // Do NOT widen this to "SUPABASE_" — that would ship
  // SUPABASE_SERVICE_ROLE_KEY (which bypasses RLS) to every visitor.
  envPrefix: "VITE_",
  server: { port: 5173 },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});

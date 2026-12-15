import { defineConfig } from "vitest/config";
import tailwind from "@tailwindcss/vite";

export default defineConfig({
  plugins: [tailwind()],
  build: { target: "es2022", sourcemap: false },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    restoreMocks: true,
    testTimeout: 20000,
  },
});

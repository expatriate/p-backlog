import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import duplicateCheck from "./.jscpd.json" with { type: "json" };
import { ISOLATED_GIT_ENV } from "./src/core/store/testing/temp-dirs.ts";
import { PORT_GUARD_ENV, PORT_GUARD_SETUP } from "./scripts/port-guard/config.ts";

// Node 22 omits node:sqlite from builtinModules, so vitest would hand it to Vite to bundle for jsdom.
const nodeBuiltinsStayExternal: Plugin = {
  name: "node-builtins-stay-external",
  enforce: "pre",
  resolveId: (id) => (id.startsWith("node:") ? { id, external: true } : null),
};

const TEST_ENV = { TZ: "Europe/Moscow", ...ISOLATED_GIT_ENV };
const SLOW_TEST_TIMEOUT = { testTimeout: 20_000 };
const NODE_TEST_TIMEOUT = process.platform === "win32" || (process.platform === "darwin" && process.arch === "x64") ? SLOW_TEST_TIMEOUT : {};

export default defineConfig({
  test: {
    restoreMocks: true,
    mockReset: true,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "src/**/*.tsx"],
      exclude: [...duplicateCheck.ignore, "src/web/main.tsx", "src/web/start.tsx", "src/cli/main.ts"],
      reporter: ["text-summary", "text"],
    },
    projects: [
      {
        test: {
          name: "node",
          include: ["src/core/**/*.test.ts", "src/cli/**/*.test.ts", "src/server/**/*.test.ts", "tests/**/*.test.ts"],
          environment: "node",
          env: { ...TEST_ENV, ...PORT_GUARD_ENV },
          setupFiles: [PORT_GUARD_SETUP],
          ...NODE_TEST_TIMEOUT,
        },
      },
      {
        plugins: [react(), nodeBuiltinsStayExternal],
        test: {
          name: "web",
          include: ["src/web/**/*.test.ts", "src/web/**/*.test.tsx"],
          environment: "jsdom",
          env: TEST_ENV,
          setupFiles: ["src/web/testing/setup.ts"],
          ...SLOW_TEST_TIMEOUT,
        },
      },
    ],
  },
});

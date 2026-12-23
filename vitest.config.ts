import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    // Real-repository Git tests spawn many child processes and use Windows
    // temp directories; running test files concurrently can exceed their
    // existing per-test limits and race teardown against still-running Git.
    fileParallelism: false,
  },
});

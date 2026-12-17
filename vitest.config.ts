import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/setup.ts"],
    // Fixture projects may contain *.test.ts files of their own; they are data, not suites.
    exclude: [...configDefaults.exclude, "test/fixtures/**"],
    // End-to-end tests spawn the CLI and build TypeScript programs; CI runners are slower than laptops.
    testTimeout: 60_000,
  },
});

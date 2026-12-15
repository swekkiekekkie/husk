import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Fixture projects may contain *.test.ts files of their own; they are data, not suites.
    exclude: [...configDefaults.exclude, "test/fixtures/**"],
  },
});

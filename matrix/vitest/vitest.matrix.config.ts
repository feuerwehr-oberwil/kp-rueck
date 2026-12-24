// Vitest config of a matrix run: the frontend's own config, unchanged, plus the cell clock as
// the first setup file. matrix/run.sh passes it with `--config`; the test files, their include
// globs and the frontend's own setup file stay as they are.
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import base from "../../frontend/vitest.config";

const frontend = resolve(__dirname, "../../frontend");
const baseSetup = [base.test?.setupFiles ?? []].flat();

export default defineConfig({
  ...base,
  root: frontend,
  test: {
    ...base.test,
    setupFiles: [resolve(__dirname, "clock.setup.ts"), ...baseSetup],
  },
});

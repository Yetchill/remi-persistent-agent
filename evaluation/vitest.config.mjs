import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: [
      JSON.parse(process.env.REMI_EVAL_OPTIONS).suite === "wire"
        ? "evaluation/wire.mjs"
        : "evaluation/evaluate.mjs",
    ],
    environment: "node",
    testTimeout: 3600000,
    hookTimeout: 180000,
    disableConsoleIntercept: true,
  },
});

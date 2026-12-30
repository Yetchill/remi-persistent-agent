// Each adapter selects its endpoint, credential source, cost guard and transport.
// No environment variable or installed provider can implicitly enable a paid run.
export const providers = {
  scripted: async () => ({ name: "Scripted", model: "scripted" }),
  deepseek: async (options, runId) =>
    (await import("./deepseek.mjs")).deepseek(options, runId),
};

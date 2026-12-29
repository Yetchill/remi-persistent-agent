import { describe, expect, it, vi } from "vitest";
import { subscriptions } from "./subscriptions";

describe("window subscriptions", () => {
  it("skips registration for a discarded strict-mode mount", async () => {
    const scope = subscriptions();
    const register = vi.fn().mockResolvedValue(vi.fn());
    scope.track(register);
    scope.dispose();
    await Promise.resolve();
    expect(register).not.toHaveBeenCalled();
  });
  it("cleans a late registration exactly once", async () => {
    const scope = subscriptions();
    const dispose = vi.fn();
    let resolve!: (fn: () => void) => void;
    scope.track(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await Promise.resolve();
    scope.dispose();
    resolve(dispose);
    await Promise.resolve();
    scope.dispose();
    expect(dispose).toHaveBeenCalledOnce();
  });
  it("detaches active listeners on close", async () => {
    const scope = subscriptions();
    const dispose = vi.fn();
    scope.track(async () => dispose);
    await Promise.resolve();
    await Promise.resolve();
    scope.dispose();
    scope.dispose();
    await Promise.resolve();
    expect(dispose).toHaveBeenCalledOnce();
  });
});

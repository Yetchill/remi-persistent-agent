type Dispose = () => void | Promise<void>;

// React may mount and tear down an effect in one turn. Do not cross the native
// bridge for a discarded mount. Late registrations must still be released.
export function subscriptions() {
  const active = new Set<Dispose>();
  let closed = false;
  const failed = (error: unknown) =>
    console.error("Window listener failed", error);
  return {
    track(register: () => Promise<Dispose>) {
      void Promise.resolve()
        .then(async () => {
          if (closed) return;
          const dispose = await register();
          if (closed) await dispose();
          else active.add(dispose);
        })
        .catch(failed);
    },
    dispose() {
      closed = true;
      active.forEach(
        (dispose) => void Promise.resolve().then(dispose).catch(failed),
      );
      active.clear();
    },
  };
}

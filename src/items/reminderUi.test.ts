import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerReminderUi } from "./reminderUi";

const { invokeMock, listenMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  listenMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));

describe("reminder UI readiness handshake", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listenMock.mockReset();
  });

  it("enables delivery only after listener registration and disables before unlisten", async () => {
    const order: string[] = [];
    const unlisten = vi.fn(() => order.push("unlisten"));
    let receiveEvent: ((event: { payload: unknown }) => void) | undefined;
    let releaseNotReady: (() => void) | undefined;
    listenMock.mockImplementation(
      async (
        _eventName: string,
        receive: (event: { payload: unknown }) => void,
      ) => {
        order.push("listen");
        receiveEvent = receive;
        return unlisten;
      },
    );
    invokeMock.mockImplementation(
      (
        _command: string,
        { ready, registrationId }: { ready: boolean; registrationId: string },
      ) => {
        expect(registrationId).toEqual(expect.any(String));
        order.push(`ready:${ready}`);
        if (ready) return Promise.resolve();
        return new Promise<void>((resolve) => {
          releaseNotReady = resolve;
        });
      },
    );
    const received = vi.fn();

    const cleanup = await registerReminderUi(received);
    expect(order).toEqual(["listen", "ready:true"]);
    receiveEvent?.({ payload: { source: "reminder", text: "⏰ 喝水" } });
    expect(received).toHaveBeenCalledWith(
      expect.objectContaining({ source: "reminder", text: "⏰ 喝水" }),
    );

    cleanup();
    expect(order).toEqual(["listen", "ready:true", "ready:false"]);
    expect(unlisten).not.toHaveBeenCalled();
    releaseNotReady?.();
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledOnce());
    expect(order).toEqual(["listen", "ready:true", "ready:false", "unlisten"]);
  });
});

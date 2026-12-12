import { afterEach, expect, it, vi } from "vitest";
import { createVibrationAdapter, vibrationControl } from "../src/bridges/peripherals/adapters/vibration";
import { createPeripheralsHost } from "../src/bridges/peripherals/host";
import { createPeripheralPermissions, type AskPermission } from "../src/bridges/peripherals/permissions";

function setup() {
  const vibrate = vi.fn(() => true);
  const ask = vi.fn<AskPermission>(async () => ({ allow: true, remember: false }));
  const permissions = createPeripheralPermissions({ ask, storage: null });
  const service = createPeripheralsHost(new Map([["vibration", createVibrationAdapter(vibrate)]]), permissions);
  return { vibrate, ask, run: vibrationControl(service) };
}

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.restoreAllMocks();
});

it("drops a trailing pause and stops the pattern when the frame is hidden", async () => {
  const { vibrate, ask, run } = setup();
  run([0, 500]);
  expect(ask).not.toHaveBeenCalled();
  run([3000, 500]);
  await vi.waitFor(() => expect(vibrate).toHaveBeenCalledWith([3000]));
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(vibrate).toHaveBeenLastCalledWith(0);
});

it("cancels an outstanding permission request when the frame becomes hidden", async () => {
  const { vibrate, ask, run } = setup();
  const answer = Promise.withResolvers<{ allow: boolean; remember: boolean }>();
  ask.mockReturnValueOnce(answer.promise);
  run(5000);
  await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(ask.mock.calls[0][2].aborted).toBe(true);
  answer.resolve({ allow: true, remember: false });
  expect(vibrate).not.toHaveBeenCalled();
});

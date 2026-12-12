import type { HostAdapter, PeripheralsService } from "../shared";
import { restoreError, serializeError } from "./errors";
import { expose, watchWindowEvent } from "./events";

const classes = {
  devicemotion: "DeviceMotionEvent",
  deviceorientation: "DeviceOrientationEvent",
  deviceorientationabsolute: "DeviceOrientationEvent",
} as const;
type MotionType = keyof typeof classes;
type Orientation = DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number };

// The nested acceleration and rotation fields are Web IDL getters.
function motionData({ acceleration, accelerationIncludingGravity, rotationRate, interval }: DeviceMotionEvent) {
  const axes = (a: DeviceMotionEventAcceleration | null) => a && { x: a.x, y: a.y, z: a.z };
  return {
    acceleration: axes(acceleration),
    accelerationIncludingGravity: axes(accelerationIncludingGravity),
    rotationRate: rotationRate && { alpha: rotationRate.alpha, beta: rotationRate.beta, gamma: rotationRate.gamma },
    interval,
  };
}

export function createMotionAdapter(native: EventTarget = window): HostAdapter {
  const supported = (Object.keys(classes) as MotionType[]).filter(type =>
    "on" + type in native && typeof Reflect.get(native, classes[type]) === "function");
  return {
    features: { motion: supported },
    prepare(method, args, context) {
      const asking = method === "requestPermission";
      const type = (asking ? args[0] : method) as MotionType;
      if (!context || !supported.includes(type) || args.length !== (asking ? 2 : 0)) {
        throw new TypeError("Unknown motion request.");
      }
      const EventClass = Reflect.get(native, classes[type]);
      if (asking && typeof EventClass.requestPermission !== "function") throw new TypeError("Unsupported permission request.");
      const absolute = type === "deviceorientationabsolute" || (type === "deviceorientation" && args[1] === true);
      const permissions = ["accelerometer", "gyroscope"];
      if (absolute) permissions.push("magnetometer");
      return {
        permissions: permissions.map(capability => ({
          capability, label: capability, reuseActive: true, needsActivation: asking,
        })),
        start(update) {
          if (asking) {
            void (async () => {
              const value = await (type === "devicemotion"
                ? EventClass.requestPermission() : EventClass.requestPermission(absolute));
              update(value === "granted" ? { type: "data", value } : { type: "end" });
            })().catch(error => update({ type: "error", ...serializeError(error) }));
            return { stop() {} };
          }
          const receive = (event: Event) => {
            if (type === "devicemotion") {
              update({ type: "data", value: motionData(event as DeviceMotionEvent) });
              return;
            }
            // Some engines also deliver absolute readings on deviceorientation.
            const compass = context.permissions.state({ source: context.source, capability: "magnetometer" }) === "granted";
            const { alpha, beta, gamma, absolute, webkitCompassHeading, webkitCompassAccuracy } = event as Orientation;
            if (absolute && !compass) return;
            update({ type: "data", value: { alpha, beta, gamma, absolute,
              ...(compass && webkitCompassHeading !== undefined && { webkitCompassHeading, webkitCompassAccuracy }) } });
          };
          native.addEventListener(type, receive);
          return { stop() { native.removeEventListener(type, receive); } };
        },
      };
    },
  };
}

export function installMotion(service: PeripheralsService, target: Window = window) {
  for (const type of (service.features.motion ?? []) as MotionType[]) {
    const EventClass = Reflect.get(target, classes[type]);
    if (!EventClass) continue;
    watchWindowEvent(type, () => {
      const session = service.start({ source: [], capability: "motion", method: type, args: [] }, update => {
        if (update.type !== "data") return;
        const data = update.value as DeviceMotionEventInit | Orientation;
        const event = new EventClass(type, data);
        if ("webkitCompassHeading" in data) {
          expose(event, "webkitCompassHeading", data.webkitCompassHeading);
          expose(event, "webkitCompassAccuracy", data.webkitCompassAccuracy);
        }
        target.dispatchEvent(event);
      });
      return session.stop;
    }, target);

    if (type === "deviceorientationabsolute" || typeof EventClass.requestPermission !== "function") continue;
    // Keep an explicit grant active for listeners installed after requestPermission resolves.
    const grants = new Map<boolean, Promise<PermissionState>>();
    expose(EventClass, "requestPermission", async (absolute = false) => {
      const compass = type === "deviceorientation" && !!absolute;
      const previous = grants.get(compass);
      if (previous) return previous;
      if (target.navigator.userActivation?.isActive === false) {
        throw new DOMException("Request motion access from a click.", "NotAllowedError");
      }
      const grant = new Promise<PermissionState>((resolve, reject) => {
        const close = () => {
          grants.delete(compass);
          session.stop();
          reject(new DOMException("Motion access ended.", "AbortError"));
        };
        const session = service.start({
          source: [], capability: "motion", method: "requestPermission", args: [type, compass],
        }, event => {
          if (event.type === "data") { resolve("granted"); return; }
          grants.delete(compass);
          target.removeEventListener("pagehide", close);
          if (event.type === "error" && event.name !== "NotAllowedError") reject(restoreError(event));
          else resolve("denied");
        });
        target.addEventListener("pagehide", close, { once: true });
      });
      grants.set(compass, grant);
      return grant;
    });
  }
}

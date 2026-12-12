import type { HostAdapter, PeripheralSession, PeripheralsService } from "../shared";
import { mediaException, serializeMediaError } from "./media/shared";
import { eventAttribute, expose } from "./events";

const axes = ["x", "y", "z"];
const accelerometer = { fields: axes, permissions: ["accelerometer"] };
const orientation = ["accelerometer", "gyroscope"];
const sensors = {
  Accelerometer: accelerometer,
  LinearAccelerationSensor: accelerometer,
  GravitySensor: accelerometer,
  Gyroscope: { fields: axes, permissions: ["gyroscope"] },
  Magnetometer: { fields: axes, permissions: ["magnetometer"] },
  AmbientLightSensor: { fields: ["illuminance"], permissions: ["ambient-light-sensor"] },
  RelativeOrientationSensor: { fields: ["quaternion"], permissions: orientation },
  AbsoluteOrientationSensor: { fields: ["quaternion"], permissions: [...orientation, "magnetometer"] },
};
type SensorName = keyof typeof sensors;
type Options = { frequency?: number; referenceFrame?: string };
type NativeSensor = EventTarget & {
  timestamp: number | null; start(): void; stop(): void; populateMatrix?(target: Float64Array): void;
};
type SensorUpdate = { type: "activate" } |
  { type: "reading"; time: number; fields: Record<string, unknown>; matrix?: Float64Array };

export function createSensorAdapter(native: object = window): HostAdapter {
  const supported = Object.keys(sensors).filter(name => typeof Reflect.get(native, name) === "function");
  return {
    features: { sensors: supported },
    prepare(method, args) {
      if (!supported.includes(method) || args.length !== 1) throw new TypeError("Unknown sensor.");
      const { fields, permissions } = sensors[method as SensorName];
      const Sensor = Reflect.get(native, method) as new (options: Options) => NativeSensor;
      const { frequency, referenceFrame } = args[0] as Options;
      return {
        permissions: permissions.map(capability => ({ capability,
          label: capability === "ambient-light-sensor" ? "ambient light sensor" : capability, reuseActive: true })),
        start(update) {
          const controller = new AbortController();
          const { signal } = controller;
          let sensor: NativeSensor | undefined;
          const emit = (value: SensorUpdate) => update({ type: "data", value });
          try {
            sensor = new Sensor({ frequency, referenceFrame });
            sensor.addEventListener("activate", () => emit({ type: "activate" }), { signal });
            sensor.addEventListener("reading", () => {
              if (sensor?.timestamp == null) return;
              const values = Object.fromEntries(fields.map(key => [key, Reflect.get(sensor!, key)]));
              const matrix = sensor.populateMatrix ? new Float64Array(16) : undefined;
              if (matrix) sensor.populateMatrix!(matrix);
              emit({ type: "reading", time: performance.timeOrigin + sensor.timestamp, fields: values, matrix });
            }, { signal });
            sensor.addEventListener("error", event => {
              update({ type: "error", ...serializeMediaError((event as Event & { error: Error }).error) });
            }, { signal });
            sensor.start();
          } catch (error) {
            update({ type: "error", ...serializeMediaError(error) });
          }
          return { stop() { controller.abort(); sensor?.stop(); } };
        },
      };
    },
  };
}

export function sensorClass(name: SensorName, service: PeripheralsService): new (options?: Options) => EventTarget & {
  start(): void; stop(): void; activated: boolean; hasReading: boolean; timestamp: number | null;
} {
  const fields = sensors[name].fields;
  return class Sensor extends EventTarget {
    activated = false;
    hasReading = false;
    timestamp: number | null = null;
    private session?: PeripheralSession;
    private matrix?: Float64Array;
    private hide = () => this.stop();
    constructor(private options: Options = {}) {
      super();
      for (const key of fields) Reflect.set(this, key, null);
      for (const type of ["reading", "activate", "error"]) eventAttribute(this, type);
      if (fields.includes("quaternion")) expose(this, "populateMatrix", (target: Float32Array | Float64Array | DOMMatrix) => {
        if (!this.matrix) throw new DOMException("No orientation reading.", "NotReadableError");
        if (ArrayBuffer.isView(target)) target.set(this.matrix);
        else target.setMatrixValue("matrix3d(" + this.matrix.join(",") + ")");
      });
    }
    start() {
      if (this.session) return;
      window.addEventListener("pagehide", this.hide);
      this.session = service.start({ source: [], capability: "sensor", method: name, args: [this.options] }, event => {
        if (event.type !== "data") {
          this.stop();
          if (event.type === "error") this.dispatchEvent(Object.assign(new Event("error"), { error: mediaException(event) }));
          return;
        }
        const value = event.value as SensorUpdate;
        if (value.type === "activate") this.activated = true;
        else {
          this.timestamp = value.time - performance.timeOrigin;
          this.hasReading = true;
          this.matrix = value.matrix;
          Object.assign(this, value.fields);
        }
        this.dispatchEvent(new Event(value.type));
      });
    }
    stop() {
      window.removeEventListener("pagehide", this.hide);
      this.session?.stop();
      this.session = undefined;
      this.activated = this.hasReading = false;
      this.timestamp = null;
      this.matrix = undefined;
      for (const key of fields) Reflect.set(this, key, null);
    }
  };
}

export function installSensors(service: PeripheralsService) {
  for (const name of service.features.sensors ?? []) {
    if (Object.hasOwn(sensors, name)) expose(window, name, sensorClass(name as SensorName, service));
  }
}

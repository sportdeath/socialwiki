import type { HostAdapter, PeripheralSession, PeripheralsService } from "../shared";
import { restoreError, serializeError } from "./errors";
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
type Reading = { type: "reading"; time: number; fields: Record<string, unknown>; matrix?: Float64Array };
type SensorUpdate = { type: "activate" } | Reading;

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
          let sensor: NativeSensor;
          const emit = (value: SensorUpdate) => update({ type: "data", value });
          const fail = (error: unknown) => update({ type: "error", ...serializeError(error) });
          try {
            sensor = new Sensor({ frequency, referenceFrame });
            sensor.addEventListener("activate", () => emit({ type: "activate" }), { signal });
            sensor.addEventListener("reading", () => {
              try {
                if (sensor.timestamp == null) return;
                const values = Object.fromEntries(fields.map(key => [key, Reflect.get(sensor, key)]));
                let matrix: Float64Array | undefined;
                if (sensor.populateMatrix) {
                  matrix = new Float64Array(16);
                  sensor.populateMatrix(matrix);
                }
                emit({ type: "reading", time: performance.timeOrigin + sensor.timestamp, fields: values, matrix });
              } catch (error) { fail(error); }
            }, { signal });
            sensor.addEventListener("error", event => fail((event as Event & { error: Error }).error), { signal });
            sensor.start();
          } catch (error) { fail(error); }
          return { stop() { controller.abort(); sensor?.stop(); } };
        },
      };
    },
  };
}

export function sensorClass(name: SensorName, service: PeripheralsService): new (options?: Options) => EventTarget & {
  start(): void; stop(): void; readonly activated: boolean; readonly hasReading: boolean; readonly timestamp: number | null;
} {
  const fields = sensors[name].fields;
  return class Sensor extends EventTarget {
    #activated = false;
    #reading?: Reading;
    #session?: PeripheralSession;
    #options: Options;
    #hide = () => this.stop();
    constructor({ frequency, referenceFrame }: Options = {}) {
      super();
      this.#options = { frequency, referenceFrame };
    }
    get activated() { return this.#activated; }
    get hasReading() { return !!this.#reading; }
    get timestamp() { return this.#reading ? this.#reading.time - performance.timeOrigin : null; }
    static {
      for (const type of ["reading", "activate", "error"]) eventAttribute(this.prototype, type);
      for (const key of fields) Object.defineProperty(this.prototype, key, {
        configurable: true, enumerable: true,
        get(this: Sensor) { return this.#reading?.fields[key] ?? null; },
      });
      if (fields.includes("quaternion")) expose(this.prototype, "populateMatrix", function (
        this: Sensor, target: Float32Array | Float64Array | DOMMatrix
      ) {
        const isBuffer = ArrayBuffer.isView(target);
        if (isBuffer && (!(target instanceof Float32Array || target instanceof Float64Array) || target.length < 16)) {
          throw new TypeError("Expected at least 16 floating-point entries.");
        }
        const matrix = this.#reading?.matrix;
        if (!matrix) throw new DOMException("No orientation reading.", "NotReadableError");
        if (isBuffer) target.set(matrix);
        else target.setMatrixValue("matrix3d(" + matrix.join(",") + ")");
      });
    }
    start() {
      if (this.#session) return;
      window.addEventListener("pagehide", this.#hide);
      this.#session = service.start({ source: [], capability: "sensor", method: name, args: [this.#options] }, event => {
        if (event.type !== "data") {
          this.stop();
          if (event.type === "error") this.dispatchEvent(Object.assign(new Event("error"), { error: restoreError(event) }));
          return;
        }
        const value = event.value as SensorUpdate;
        if (value.type === "activate") this.#activated = true;
        else this.#reading = value;
        this.dispatchEvent(new Event(value.type));
      });
    }
    stop() {
      window.removeEventListener("pagehide", this.#hide);
      this.#session?.stop();
      this.#session = undefined;
      this.#activated = false;
      this.#reading = undefined;
    }
  };
}

export function installSensors(service: PeripheralsService) {
  for (const name of service.features.sensors ?? []) {
    if (Object.hasOwn(sensors, name)) expose(window, name, sensorClass(name as SensorName, service));
  }
}

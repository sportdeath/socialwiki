import { validateSource, type SourceSegment } from "../source";
import type { PermissionRequirement, PeripheralRequest } from "./shared";
import { createPermissionUI } from "./ui";
import type { AskTool } from "../tools/shared";

export const PERMISSION_STORAGE_KEY = "socialwiki.peripherals.permissions.v1";
export type PermissionScope = Pick<PeripheralRequest, "source" | "capability">;
type Decision = PermissionScope & { label: string; allow: boolean };
export type PermissionEntry = Decision & { remembered: boolean; active: boolean };
export type DataPermissionEntry = { source: SourceSegment[]; href: string };
export type PermissionAnswer = { allow: boolean; remember: boolean };
export type AskPermission = (source: SourceSegment[], permissions: PermissionRequirement[],
  signal: AbortSignal) => Promise<PermissionAnswer>;
export type PeripheralPermissions = {
  authorize(source: SourceSegment[], permissions: PermissionRequirement[], signal: AbortSignal,
    onRevoke?: () => void): Promise<boolean>;
  state(scope: PermissionScope): PermissionState;
  subscribe(listener: () => void): () => void;
  revoke(scope: PermissionScope): void;
  show(source: SourceSegment[]): void;
  registerDocument(source: SourceSegment[]): () => void;
};

// The host origin namespaces storage; IDs carry authority, names are labels.
export function permissionKey(scope: PermissionScope) {
  return JSON.stringify([scope.capability, ...scope.source.map(({ id }) => id)]);
}

export function createPeripheralPermissions(options: {
  storage?: Storage | null;
  ask?: AskPermission;
  askTool?: AskTool;
  dataPermissionUrl?: (source: SourceSegment[]) => string;
} = {}): PeripheralPermissions & { askTool: AskTool } {
  let storage: Storage | undefined;
  try { storage = options.storage === undefined ? window.localStorage : options.storage ?? undefined; } catch { /* Session only. */ }
  let decisions = new Map<string, Decision>();
  const listeners = new Set<() => void>();
  const granted = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const active = new Map<() => void, Decision[]>();
  const documents = new Set<SourceSegment[]>();
  const sourceKey = (source: SourceSegment[]) => JSON.stringify(source.map(({ id }) => id));
  let visibleSource: SourceSegment[] = [];
  let queue: Promise<unknown> = Promise.resolve();

  function load() {
    if (!storage) return;
    let saved: string | null;
    try { saved = storage.getItem(PERMISSION_STORAGE_KEY); }
    catch { storage = undefined; return; }
    const previous = decisions;
    try {
      decisions = new Map(JSON.parse(saved ?? "[]").map((value: Decision) => {
        if (!value || typeof value.capability !== "string" || typeof value.label !== "string" ||
            (value.allow !== undefined && typeof value.allow !== "boolean")) throw new TypeError("Invalid decision");
        const decision = { ...value, source: validateSource(value.source), allow: value.allow ?? true };
        return [permissionKey(decision), decision];
      }));
    } catch { decisions = new Map(); } // Corrupt saved data must not authorize access.
    stopRevoked(previous);
  }
  function stopRevoked(previous?: Map<string, Decision>) {
    for (const [stop, requested] of [...active]) {
      const revoked = requested.some(scope => {
        const key = permissionKey(scope);
        const allowed = decisions.get(key)?.allow;
        // A new block also ends one-time grants that were never stored.
        return allowed === false ? granted.has(stop) : allowed === undefined && previous?.get(key)?.allow;
      });
      if (revoked) stop();
    }
  }
  function state(scope: PermissionScope): PermissionState {
    const key = permissionKey(scope);
    const saved = decisions.get(key);
    if (saved) return saved.allow ? "granted" : "denied";
    return [...active].some(([callback, permissions]) => granted.has(callback) &&
      permissions.some((permission) => permissionKey(permission) === key)) ? "granted" : "prompt";
  }
  function save() {
    try { storage?.setItem(PERMISSION_STORAGE_KEY, JSON.stringify([...decisions.values()])); }
    catch { storage = undefined; } // Keep the same decisions in memory this session.
  }
  function entries(): PermissionEntry[] {
    const openSources = new Map([...documents].map((source) => [sourceKey(source), source]));
    const rows = new Map<string, PermissionEntry>([...decisions].map(([key, decision]) =>
      [key, { ...decision, remembered: true, active: false }]));
    for (const decision of [...active.values()].flat()) {
      const key = permissionKey(decision);
      rows.set(key, { ...(rows.get(key) ?? { ...decision, remembered: false }), active: true });
    }
    return [...rows.values()].filter((entry) =>
      visibleSource.every((segment, index) => entry.source[index]?.id === segment.id) &&
      (entry.active || openSources.has(sourceKey(entry.source))))
      .map((entry) => ({ ...entry, source: openSources.get(sourceKey(entry.source)) ?? entry.source }));
  }
  function dataEntries(): DataPermissionEntry[] {
    const dataPermissionUrl = options.dataPermissionUrl;
    if (!dataPermissionUrl) return [];
    const openSources = new Map<string, SourceSegment[]>();
    for (const source of documents) {
      if (visibleSource.every((segment, index) => source[index]?.id === segment.id)) {
        openSources.set(sourceKey(source), source);
      }
    }
    return [...openSources.values()]
      .sort((left, right) => left.map(({ name }) => name).join("\n")
        .localeCompare(right.map(({ name }) => name).join("\n")))
      .map((source) => ({ source, href: dataPermissionUrl(source) }));
  }
  function revoke(scope: PermissionScope) {
    const key = permissionKey(scope);
    load();
    decisions.delete(key);
    save();
    for (const [stop, requested] of [...active]) if (requested.some((decision) => permissionKey(decision) === key)) stop();
    notify(); ui?.refresh();
  }
  const ui = options.ask ? undefined : createPermissionUI(
    entries,
    revoke,
    options.dataPermissionUrl ? dataEntries : undefined,
  );
  const ask = options.ask ?? ui!.ask;
  const askTool = options.askTool ?? ui?.askTool;
  load();
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== PERMISSION_STORAGE_KEY) return;
    load();
    notify(); ui?.refresh();
  });
  return {
    state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    registerDocument(source) {
      // Each iframe owns a distinct registration, even when its scope is inherited.
      const document = [...source];
      documents.add(document);
      ui?.refresh();
      return () => { documents.delete(document); ui?.refresh(); };
    },
    show(source) { visibleSource = source; ui?.showManager(); },
    // Use the same modal queue, but never read or save a device permission
    // for a tool. Each decision is bound to one live call.
    askTool(request, signal) {
      const result = queue.then(async () => {
        if (!askTool || signal.aborted) return false;
        const allowed = await askTool(request, signal);
        return allowed && !signal.aborted;
      });
      queue = result.then(() => {}, () => {});
      return result;
    },
    authorize(source, permissions, signal, onRevoke) {
      if (signal.aborted) return Promise.resolve(false);
      if (!permissions.length) return Promise.resolve(true);
      const requested = permissions.map(({ capability, label }) => ({ capability, label, source, allow: true }));
      const blocked = () => requested.some(scope => decisions.get(permissionKey(scope))?.allow === false);
      if (onRevoke) {
        active.set(onRevoke, requested);
        signal.addEventListener("abort", () => { active.delete(onRevoke); granted.delete(onRevoke); notify(); ui?.refresh(); }, { once: true });
      }
      const result = queue.then(async () => {
        if (signal.aborted) return false;
        load();
        if (blocked()) return false;
        const missing = permissions.filter(({ capability, singleUse, needsActivation, reuseActive }) => {
          if (singleUse || (needsActivation && navigator.userActivation?.isActive === false)) return true;
          const scope = { capability, source };
          return reuseActive ? state(scope) !== "granted" : !decisions.has(permissionKey(scope));
        });
        if (!missing.length) return true;
        const answer = await ask(source, missing, signal);
        if (signal.aborted) return false;
        load(); // A different tab may have blocked the device while we were asking.
        if (signal.aborted || blocked()) return false;
        if (answer.remember) {
          for (const { capability, label, singleUse } of missing) {
            if (singleUse) continue;
            const decision = { source, capability, label, allow: answer.allow };
            decisions.set(permissionKey(decision), decision);
          }
          save();
          if (!answer.allow) stopRevoked();
        }
        ui?.refresh();
        return answer.allow;
      });
      const authorized = result.then((allowed) => {
        if (allowed && !signal.aborted && onRevoke) granted.add(onRevoke);
        notify();
        return allowed;
      });
      queue = authorized.catch(() => {});
      return authorized;
    },
    revoke,
  };
}

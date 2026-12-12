import { composeAddress, composeQuery, parseAddress, parseQuery } from "../../kernel/src/route";

const maxInline = 8192;
const lifetime = 30 * 24 * 60 * 60 * 1000;
type Draft = { id: string; site: string; html: string; saved: number };

function edit(query: string) {
  const root = parseQuery(query);
  const { name, query: inner } = parseAddress(root.address);
  if (name !== "e" && name !== "edit") return;
  const { params, address } = parseQuery(inner);
  if (!params || !address) return;
  return {
    params,
    site: parseAddress(address).name,
    serialize: () => composeQuery(root.params, composeAddress(name, composeQuery(params, address))),
  };
}

export function needsStorage(query: string) {
  const params = edit(query)?.params;
  if (!params) return false;
  const html = params.get("draft");
  return html !== null && (html.length > maxInline || params.has("draftKey"));
}

export function hasReference(query: string) {
  return !!edit(query)?.params.has("draftKey");
}

export function createEditorDrafts(factory?: IDBFactory) {
  const owned = new Set<string>();
  let connection: Promise<IDBDatabase> | undefined;
  function database() {
    return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = (factory ?? window.indexedDB).open("socialwiki-editor-drafts", 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("drafts", { keyPath: "id" });
        store.createIndex("saved", "saved");
      };
      request.onerror = () => { connection = undefined; reject(request.error); };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = undefined; };
        resolve(db);
      };
    });
  }
  return {
    async compact(query: string, currentQuery: string) {
      const route = edit(query)!;
      const html = route.params.get("draft")!;
      const current = edit(currentQuery);
      const previous = current?.site === route.site ? current.params.get("draftKey") : null;
      // Opening a copied link in another tab forks the first write.
      const reuse = previous && owned.has(previous);
      const id = reuse ? previous : crypto.randomUUID();
      const db = await database();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("drafts", "readwrite");
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error("Draft storage is unavailable."));
        const store = tx.objectStore("drafts");
        if (!reuse) {
          const expired = store.index("saved").openCursor(IDBKeyRange.upperBound(Date.now() - lifetime));
          expired.onsuccess = () => {
            const row = expired.result;
            if (!row) return;
            row.delete();
            row.continue();
          };
        }
        store.put({ id, html, site: route.site, saved: Date.now() } satisfies Draft);
      });
      owned.add(id);
      route.params.delete("draft");
      route.params.set("draftKey", id);
      return route.serialize();
    },
    async expand(query: string) {
      const route = edit(query)!;
      const id = route.params.get("draftKey")!;
      route.params.delete("draftKey");
      try {
        const db = await database();
        const record = await new Promise<Draft | undefined>((resolve, reject) => {
          const request = db.transaction("drafts").objectStore("drafts").get(id);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        if (record?.site === route.site) {
          route.params.set("draft", record.html);
          return route.serialize();
        }
      } catch { /* The editor can still offer the published version. */ }
      route.params.delete("draft");
      route.params.set("draftUnavailable", "1");
      return route.serialize();
    },
  };
}

export const draftRequest = "sw-editor-draft";
export const draftResult = "sw-editor-draft-result";

/** The outer copy of the loader is the only one with access to IndexedDB. */
export function installDraftStorage() {
  const drafts = createEditorDrafts();
  document.addEventListener(draftRequest, async (event) => {
    const root = document.querySelector("sw-transclude");
    if (!root || event.target !== root) return;
    const { id, query } = (event as CustomEvent).detail;
    const current = root.getAttribute("query") ?? "";
    // Reads can only expand the reference already present in the address bar.
    if (query === undefined && hasReference(current)) {
      root.send(draftResult, { id, query: await drafts.expand(current) });
    } else if (typeof query === "string" && needsStorage(query)) {
      try {
        root.send(draftResult, { id, query: await drafts.compact(query, current) });
      } catch {
        root.send(draftResult, { id });
        window.alert("The browser could not save this large draft. Free up site storage and try again.");
      }
    }
  });
}

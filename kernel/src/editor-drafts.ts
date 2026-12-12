import { composeAddress, composeQuery, parseAddress, parseQuery } from "./route";

const maxInline = 8192;
const lifetime = 30 * 24 * 60 * 60 * 1000;
type Draft = { id: string; site: string; html: string; saved: number };

function edit(query: string) {
  const root = parseQuery(query);
  const { name, query: inner } = parseAddress(root.address);
  if (name !== "e" && name !== "edit") return;
  const { params, address } = parseQuery(inner);
  if (!params || !address) return;
  return { params, site: parseAddress(address).name, serialize: () =>
    composeQuery(root.params, composeAddress(name, composeQuery(params, address))) };
}

/** Only the top-level wiki accesses this origin's IndexedDB. Frames receive normal draft parameters. */
export function createEditorDrafts(factory?: IDBFactory) {
  const owned = new Set<string>();
  let connection: Promise<IDBDatabase> | undefined;
  function database() {
    return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = (factory ?? window.indexedDB).open("socialwiki-editor-drafts", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("drafts", { keyPath: "id" }).createIndex("saved", "saved");
      request.onerror = () => { connection = undefined; reject(request.error); };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = undefined; };
        resolve(db);
      };
    });
  }
  return {
    needsStorage(query: string) {
      const params = edit(query)?.params;
      const html = params?.get("draft");
      return html != null && (html.length > maxInline || params!.has("draftKey"));
    },
    async compact(query: string, currentQuery: string) {
      const route = edit(query)!;
      const html = route.params.get("draft")!;
      const current = edit(currentQuery);
      const previous = current?.site === route.site ? current.params.get("draftKey") : null;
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
          expired.onsuccess = () => { const row = expired.result; if (row) { row.delete(); row.continue(); } };
        }
        store.put({ id, html, site: route.site, saved: Date.now() } satisfies Draft);
      });
      owned.add(id);
      route.params.delete("draft"); route.params.set("draftKey", id);
      return route.serialize();
    },
    hasReference(query: string) { return !!edit(query)?.params.has("draftKey"); },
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
        if (record?.site === route.site) { route.params.set("draft", record.html); return route.serialize(); }
      } catch { /* The editor can still offer the published version. */ }
      route.params.delete("draft"); route.params.set("draftUnavailable", "1");
      return route.serialize();
    },
  };
}

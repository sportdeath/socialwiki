import theme from "../../../../theme.css";
import style from "./ui.css";
import type { AskTool } from "../tools/shared";
import type { AskPermission, DataPermissionEntry, PermissionAnswer, PermissionEntry, PermissionScope } from "./permissions";

/** A fixed host-owned surface. Only textContent receives document-supplied labels. */
export function createPermissionUI(
  entries: () => PermissionEntry[],
  revoke: (scope: PermissionScope) => void,
  dataEntries?: () => DataPermissionEntry[],
) {
  const container = document.createElement("div");
  const shadow = container.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>${theme}\n${style}</style>
    <dialog aria-label="Permissions">
      <h2>Permissions</h2>
      <section id="request" hidden>
        <p id="source"></p>
        <div id="tool" hidden>
          <p>Provided by <bdi id="provider-name"></bdi></p>
          <small id="description"></small>
          <details>
            <summary>Request details</summary>
            <small>Requested by</small><p id="caller-path"></p>
            <small>Provided by</small><p id="provider"></p>
            <small>Arguments</small><pre id="arguments"></pre>
          </details>
        </div>
        <label><input type="checkbox"> Remember this decision</label>
        <div class="actions"><button id="deny" autofocus>Deny</button><button id="allow" class="allow">Allow</button></div>
      </section>
      <section id="manager" hidden>
        <section id="data-manager" hidden>
          <h3>Data access</h3>
          <p id="data-empty">No pages are currently open.</p>
          <ul id="data-links"></ul>
        </section>
        <section class="manager-section">
          <h3>Device and browser access</h3>
          <p id="empty">No device permissions for currently open pages.</p>
          <table><thead><tr><th scope="col">Site</th><th scope="col">Permission</th><th scope="col">Action</th></tr></thead><tbody></tbody></table>
        </section>
        <div class="actions"><button id="close">Close</button></div>
      </section>
    </dialog>`;
  const find = <T extends HTMLElement>(selector: string) => shadow.querySelector<T>(selector)!;
  const panel = find<HTMLDialogElement>("dialog");
  const request = find<HTMLElement>("#request");
  const manager = find<HTMLElement>("#manager");
  const remember = find<HTMLInputElement>("input");
  let pending: { resolve: (answer: PermissionAnswer) => void; signal: AbortSignal } | undefined;
  const mount = () => { if (!container.isConnected) document.body.append(container); };
  const label = (scope: Pick<PermissionScope, "source">) =>
    [location.host, ...scope.source.map(({ name }) => name || "Unnamed")].join(" › ");

  function finish(answer: PermissionAnswer = { allow: false, remember: false }) {
    const current = pending;
    pending = undefined;
    current?.signal.removeEventListener("abort", dismiss);
    panel.close();
    current?.resolve(answer);
  }
  const dismiss = () => finish();
  find("#allow").onclick = () => finish({ allow: true, remember: remember.checked });
  find("#deny").onclick = () => finish({ allow: false, remember: remember.checked });
  find("#close").onclick = dismiss;
  panel.addEventListener("cancel", (event) => { event.preventDefault(); dismiss(); });
  // Require both ends of a click on the backdrop; dragging from inside is not denial.
  const outside = (event: MouseEvent) => {
    const rect = panel.getBoundingClientRect();
    return event.target === panel && (event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom);
  };
  let startedOutside = false;
  panel.addEventListener("pointerdown", (event) => { startedOutside = outside(event); });
  panel.addEventListener("click", (event) => { if (startedOutside && outside(event)) dismiss(); startedOutside = false; });

  function renderManager() {
    const rows = entries();
    const dataRows = dataEntries?.() ?? [];
    find("#data-manager").hidden = dataEntries === undefined;
    find("#data-empty").hidden = dataRows.length > 0;
    find("#data-links").replaceChildren(...dataRows.map((entry) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = label(entry);
      const link = document.createElement("a");
      link.href = entry.href;
      link.textContent = "Review data permissions ↗";
      link.setAttribute("aria-label", `Review data permissions for ${label(entry)}`);
      item.append(name, link);
      return item;
    }));
    find("#empty").hidden = rows.length > 0;
    find("table").hidden = rows.length === 0;
    find("tbody").replaceChildren(...rows.map((entry) => {
      const row = document.createElement("tr");
      row.innerHTML = "<td></td><td><span></span><small></small></td><td><button></button></td>";
      row.querySelector("td")!.textContent = label(entry);
      row.querySelector("span")!.textContent = entry.label.charAt(0).toUpperCase() + entry.label.slice(1);
      row.querySelector("small")!.textContent = [entry.allow ? "Allowed" : "Blocked",
        entry.remembered ? "Remembered" : "This request only", entry.active ? "Active request" : ""].filter(Boolean).join(" · ");
      const button = row.querySelector("button")!;
      button.textContent = entry.allow ? "Revoke" : "Forget decision";
      button.setAttribute("aria-label", `${button.textContent}: ${entry.label} for ${label(entry)}`);
      button.onclick = () => revoke(entry);
      return row;
    }));
  }
  function openRequest(signal: AbortSignal, tool: boolean): Promise<PermissionAnswer> {
    if (signal.aborted) return Promise.resolve({ allow: false, remember: false });
    mount();
    panel.classList.remove("manager");
    request.hidden = false;
    manager.hidden = true;
    find("#tool").hidden = !tool;
    find("#allow").textContent = tool ? "Allow once" : "Allow";
    remember.checked = false;
    return new Promise((resolve) => {
      pending = { resolve, signal };
      signal.addEventListener("abort", dismiss, { once: true });
      if (!panel.open) panel.showModal();
    });
  }
  const ask: AskPermission = (source, permissions, signal) => {
    const names = new Intl.ListFormat("en", { type: "conjunction" }).format(permissions.map(({ label }) => label));
    const action = permissions.length === 1 ? permissions[0].action : undefined;
    find("h2").textContent = `Allow this site to ${action ?? `access your ${names}`}?`;
    find("#source").textContent = label({ source });
    remember.closest("label")!.hidden = permissions.some(permission => permission.singleUse);
    return openRequest(signal, false);
  };
  const askTool: AskTool = async (tool, signal) => {
    const text = (value: string) => value.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, " ");
    const path = (parts: string[]) => [location.host, ...parts.map(text)].join(" › ");
    remember.closest("label")!.hidden = true;
    const name = document.createElement("bdi");
    name.id = "tool-name";
    name.textContent = text(tool.name);
    find("h2").replaceChildren("Allow one use of ", name, "?");
    find("#source").textContent = "Requested by " + text(tool.caller.at(-1) || "Unnamed");
    find("#provider-name").textContent = text(tool.provider.at(-1) || "Unnamed");
    find<HTMLDetailsElement>("#tool details").open = false;
    find("#caller-path").textContent = path(tool.caller);
    find("#provider").textContent = path(tool.provider);
    find("#description").textContent = text(tool.description);
    find("#arguments").textContent = JSON.stringify(tool.input, null, 2);
    const answer = await openRequest(signal, true);
    find("#arguments").textContent = "";
    return answer.allow;
  };
  return {
    ask,
    askTool,
    showManager() {
      if (pending) { panel.focus(); return; }
      mount();
      panel.classList.add("manager");
      request.hidden = true;
      manager.hidden = false;
      find("h2").textContent = "Permissions";
      renderManager();
      if (!panel.open) panel.showModal();
    },
    refresh() { if (panel.open && !pending) renderManager(); },
  };
}

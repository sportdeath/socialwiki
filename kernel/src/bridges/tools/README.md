# Tools

A tool is an operation offered by a live document. The kernel supplies discovery, validation, routing and consent. Each document defines its own operations. The interface borrows the registration shape and handle identity of [WebMCP](https://webmachinelearning.github.io/webmcp/). It uses sandboxed document relationships for sharing and leaves native model APIs alone.

## Register and call

```js
const help = await window.tools.register({
  name: "help",
  description: "Explain how to edit this document.",
  outputSchema: { type: "string" },
  execute: () => "Select a paragraph and choose Edit."
})

const article = document.querySelector("#article")
const revoke = article.provideTool(help)
```

Inside the article, call `await window.tools.call("help")`. For an operation with no arguments, omit `inputSchema`. The kernel supplies and advertises `{ type: "object", additionalProperties: false }` and rejects extra arguments. Always specify `outputSchema`.

Names are case sensitive and can repeat, even within a document. `tools.call(name, input)` searches only tools provided by your parent. It rejects with `NotFoundError` if there are no matches and `InvalidStateError` if there are several. Use `tools.call(handle, input)` to select a specific match or to call your own or a descendant's tool.

Ancestors discover every registration. Keep private functions inside the document. A descendant or sibling sees an operation from outside its subtree only when its parent provides it. Each additional downward step is explicit. A containing document can therefore offer a sibling's operation without copying its implementation.

```js
const stopWatching = tools.watch({}, (tool, { via, direct }) => {
  if (via === editor && direct && tool.name === "previewColor")
    return palette.provideTool(tool)
})
```

Each callback returns the revoker from `provideTool`. Calling `stopWatching()` ends this watch's handoffs. If another watch still shares the same registration with the palette, the palette keeps the same handle. The editor's original registrations stay live.

## Fallbacks

```js
revoke() // end the regular provision of help from the first example
const removeDefault = article.provideTool(help, { fallback: true })
const removeOverride = article.provideTool(customHelp) // also named "help"
removeOverride() // the article receives a fresh handle for the default
```

For each child and name, offer all regular provisions if any exist. Otherwise offer all fallbacks. Each visible match is discoverable. Name lookup still requires exactly one. A refusal, error or ambiguous name never retries another provider.

An override withdraws that child's fallback handles, their onward provisions and pending calls. Other children keep their own offers. Restoring a fallback triggers a new `watch` callback. Forwarding a tool is a regular provision unless the forwarding document also specifies `fallback: true`.

Providing the same handle several times to one child produces one offer. It counts as regular while any regular provision remains. A permission requirement on any of those provisions still applies.

## Discovery

`tools.watch(schema, listener)` calls the listener synchronously for each current match, then for each new match. If there are no matches, the listener receives no calls. The listener can return a cleanup function for that exact tool. Unchanged handles keep their existing setup.

```js
const stop = tools.watch({}, (tool, { via }) => {
  if (via !== parent || tool.name !== "help") return
  const button = document.createElement("button")
  button.textContent = tool.description
  button.onclick = () => tools.call(tool).then(showHelp, showError)
  menu.append(button)
  return () => button.remove()
})
```

Withdrawal runs the matching cleanup once, before setup for a replacement. Changes in a single turn may arrive together.

`stop()` ends the watch and immediately runs every outstanding cleanup once. Repeated calls have no effect. In the example, stopping removes all remaining buttons.

To collect only the tools visible now, stop immediately after the synchronous callbacks.

```js
const found = []
const stop = tools.watch({}, (tool, { via, direct }) => {
  if (via === editor && direct) found.push(tool)
})
stop()
```

This callback returns no cleanup, so `found` keeps the handles. You can call each handle until its underlying registration or route ends.

Use a draft-07 JSON Schema over the whole description. `{}` matches everything visible. The kernel rejects unknown schema keywords so a typo like `{ name: "help" }` cannot silently share every tool. As in Graffiti discovery, include `required` when filtering optional properties. Every description contains `name`, `description`, `inputSchema`, `outputSchema`, `title` (default `""`), `annotations` (default `{}`) and `source`. The local registration's `unregister` method stays outside the description.

```js
// mapId is an opaque Guard ID obtained earlier.
const schema = {
  properties: {
    name: { const: "getLocation" },
    source: { properties: { id: { const: mapId } } }
  }
}
tools.watch(schema, tool => console.log(tool.source.path.join(" › ")))
```

### Who and where

`tool.source` and `execute(input, { caller })` use one shape. `id` matches that document's `window.guard.id`. `path` lists the names of its permission scopes from the root down. The host constructs both from the connection tree. The root has an empty path, and `permission-scope="inherit"` adds no segment. A tool keeps its registration-time names through forwarding. Calls use the caller's current names. Renaming a scope changes no IDs.

A browser can share a tool from View → Garden → Map with Assistant. If View inherits, Assistant sees `tool.source.path` as `["Garden", "Map"]`. After approval Map sees `caller.path` as `["Assistant"]`. [Try the example](../../../../examples/tool-environment/README.md).

Both `watch` and `execute` also supply local routing context as the second callback argument. Use it only when a particular live connection matters.

| Field | Meaning |
| --- | --- |
| `via` | `window` for local activity, `parent` for traffic from above, or the transclusion that connects this branch. |
| `direct` | True when that connection is the endpoint itself. For example, `via === view` includes Garden and Map, while `via === view && direct` selects View alone. |

Guard IDs can be shared by multiple frames. A parent assigns its children's IDs and display names. Never infer permission or a particular live instance from a label or ID. Sharing discloses the registrar's identity before use. Calls disclose the caller's identity to the provider and relays after any required approval. A document can read its own scope names by registering a tool. Keep private information out of labels.

Prefer a handle when a menu or user has selected a particular tool. A stale or copied handle rejects with `InvalidStateError`.

## Lifetimes

| Object | Lifetime |
| --- | --- |
| Registration | Ends with the provider document, `registration.unregister()` or the registration's optional abort signal. A new registration with the same name is independent. |
| Provision | Each call to `provideTool` returns an independent revoker. A new `src` or `srcdoc` receives fresh handles for active offers on the same element. Changing `id` or `permission-scope`, disconnecting, withdrawing the source or calling the revoker ends the provision. |
| Invocation | One caller, target, route and argument snapshot. Replacing any participating document cancels pending approval and work. Ordinary parameter changes do not revoke live tools. For edits to changing data, verify the revision in the provider. |

During asynchronous source resolution a new provision waits for the resolved document. It cannot be delivered to the previous occupant. Use `provideTool` for all downward sharing. Tool descriptions can reveal information before the user permits any call.

## Permissions and interception

Calling your own or a descendant's tool needs no tool prompt. Each `provideTool(tool)` adds a requirement to ask on use. Pass `{ requirePermission: false }` to forward your existing access without adding a requirement.

```js
// Forward the help tool with whatever restrictions it already has.
const stop = tools.watch({}, (tool, { via }) => {
  if (via === parent && tool.name === "help")
    return article.provideTool(tool, { requirePermission: false })
})
```

If **any** handoff requires permission, the host asks once per invocation, before delivering arguments. This includes overlapping provisions on the same element. Removing a stricter provision updates future calls through existing handles. A shared guard ID never overrides this rule.

With no requirement anywhere on the route, the recipient can call the tool silently and can pass that access to its own children. This includes a sibling's tool supplied by their common parent. Delegate only what you trust the recipient and its descendants to use. A replacement document on the same element and permission identity receives the same access.

The dialog identifies both endpoints and lets the user inspect arguments. Deny or dismiss rejects with `NotAllowedError`. No tool decisions are stored. Existing Graffiti and peripheral checks still apply.

The kernel supplies `execute(input, { caller, via, direct, signal })`. Forwarding a handle preserves its registrar. Calling another tool starts a fresh invocation with the current document as caller.

After authorization, each receiving document gets a cancelable `toolcall` on the incoming transclusion, or on `window` for incoming parent and local calls. The event bubbles locally. Observe the call or synchronously decline it with `preventDefault()`. Only the registered provider can answer. To offer a different implementation, register and provide your own tool under the same name.

```js
article.addEventListener("toolcall", event => {
  if (event.detail.tool === help && locked) event.preventDefault()
})
```

`event.detail` carries the same context as `execute`, plus `tool` and `input`. An ancestor can always act for its children. Keep consequential operations narrow and verify their targets.

The owner validates both JSON schemas and checks arguments and results. Remote checks use the [structural subset](schema.ts) to avoid executing a peer's expressions or following references. Execution returns a JSON value directly, preserving strings, numbers, booleans, arrays, objects and null. No JSON parsing is needed. Treat peer-provided descriptions and replies as untrusted data. Pass `{ signal }` as the third argument to cancel an invocation. Long-running callbacks should honor the second argument's `signal`. Cancellation cannot undo a completed effect.

## The document environment

In `tools.watch({}, (tool, { via }) => …)`, check `via === parent` to see what the container offers. The [environment](environment.ts) provides default tools for navigation, history traversal and document resolution. Only a publicly routed child receives the history traversal default. Each default belongs to one boundary. Its handle is visible to the recipient. Defaults leave the container free to register its own implementations under the same names.

The kernel provides these defaults with `{ fallback: true, requirePermission: false }`. To override one, provide a regular tool of that name on the child. The handler receives the actual sending transclusion and looks up its current route.

A child advertises `setQuery` when ready. Its parent calls it with the latest state, then on subsequent changes. A [getter and optional receiver](value.ts) support both immediate reads and subscriptions. Attaching a receiver sends the current snapshot. Revoking it stops updates. The local DOM still reports ordinary state changes and allows interception of tool calls.

## Implementation

The [parent](parent.ts) consumes the initial `sw-tools` event after the event bridge checks the sender. It transfers a private port to the [host](host.ts). The public document interface has no cross-frame event dispatcher. A [document](child.ts) can introduce only its own children. The host records the physical tree separately from inherited permission paths. It checks the requirements on the exact route at the start of each call and accepts each answer only on the expected connection. The shared [permission queue](../peripherals/permissions.ts) serializes device and tool requests.

See the [kernel tests](../../../test/tools.spec.ts).

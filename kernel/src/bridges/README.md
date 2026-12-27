# Bridges

Bridges restore selected capabilities across Social.Wiki's sandboxed iframe
boundaries such as navigation, resolution, sizing, and a Graffiti connection.
Each capability has a `child` and a `parent` half. These names identify which
side installs the bridge, not the direction in which information or actions travel;
oftentimes information flows in both directions across a bridge.

Both sides use symmetric entry points such as `installEventsChild()` and
`installEventsParent()`. `./child.ts` and `./parent.ts` combine these individual
entry points into functions that install all child or parent bridges at once:
`installChildBridgeEndpoints` and `createParentBridgeEndpointInstaller`.

`source.ts` provides shared transclusion name/ID and permission-scope composition
for guarded bridges. Ancestors intentionally control descendant scopes; a parent
can delegate its own scope with `permission-scope="inherit"`. Graffiti uses these
helpers, and future guarded bridges should use the same identity logic.

## Bridge Catalog

- `events` is private transport for the initial tools port, external embeds and autosizing. It never dispatches application messages to document code.
- [`tools`](tools/README.md) routes live registrations up the frame tree and explicit
  provisions down. Each provision requires permission by default. The host prompts
  once per invocation if any provision on the route requires it.
- `navigation`: link handling across documents. Containers may replace the
  default by providing a `navigate` tool to one child. A routed transclusion then
  composes query-relative navigation with its `route` and forwards it outward;
  an empty route forwards unchanged. An unrouted side transclusion instead
  calls `transclude.navigate()` to keep unhandled query-relative navigation
  local and ignores other unhandled destinations. The same route serializes
  native link affordances such as
  hover, copying, and opening a new tab. Fragment-only links (`#` or `#section`,
  but not a Social.Wiki route beginning `#/`) scroll within their own document.
- `history`: forwards `back()`, `forward()`, and nonzero `go()` through publicly
  routed transclusions to the tab's History object. The bridge ignores traversal
  requests from unrouted side transclusions; state mutation methods are not bridged.
- `resolution`: the ability for a document to be resolved according to Social.Wiki's lenses.
  Its default root policy displays every address through Social.Wiki's View lens.
- `autosize`: reports a document's content extent to its container. A lens can
  use `autosize="inherit"` on a displayed transclusion; the bridge passes the
  containing document's mode inward and measures the lens's own layout.
- `document-metadata`: reports a document's native `<title>` and supported
  `<link rel="icon">` to its immediate container. The container chooses whether
  that child represents its own title and icon; side transclusions have no
  automatic effect on the browser tab. Icons crossing the bridge must be
  absolute HTTPS URLs or image `data:` URLs. Document serialization resolves
  relative icon URLs from fetched documents first; unresolved relative and blob
  URLs are ignored.
- `embeds`: renders external HTTP(S) iframes in the host while their placeholders
  stay in the document layout. Each ancestor clips its own layer and reports
  available scrolling. The provider keeps its origin and has no wiki bridges.
  The app's `contentWindow.postMessage()` targets the real provider window.
  Providers that post to `parent` reach the app over a dedicated message port.
  Geometry updates are asynchronous and approximate complex CSS effects.
- `graffiti`: a [graffiti](https://github.com/graffiti-garden/graffiti) connection.
- `peripherals`: a shared guarded connection for browser capabilities, with
  adapters for geolocation, camera/microphone, local files, notifications,
  and permission queries.
  See [peripherals](peripherals/README.md) for permission and lifecycle behavior.

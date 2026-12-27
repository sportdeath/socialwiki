# Transclude

`<sw-transclude>` maintains one Social.Wiki document inside a sandboxed iframe.
It resolves a document, displays it, and attaches the bridges needed to
communicate across that iframe boundary.

## Element contract

```html
<sw-transclude
  src="my-cool-profile"
  route="?/profile"
  autosize="height"
  id="profile"
  name="Profile"
></sw-transclude>
```

The element supports:

- `src`: an address identifying a document that is passed to a document resolver.
  This should be equivalent to the string found in Social.Wiki's browser address bar.
  If the `src` starts with `?`, the parameters preceding the first `/` are passed
  to the resolving lens. For example, the default View lens will interpret
  `?version=media-id/example` as a specific version of the page named "example".
- `srcdoc`: HTML for directly rendering a document by its source code. `srcdoc` is only used when
  `src` is absent.
- `query`: state passed to a page for a direct `srcdoc`, such as
  `query="?/mysubpage"`.
  When `src` is present query is not used as the query is implicitly contained in the
  src, e.g. `src="mypage?/mysubpage"`
- `route`: the child's public route. For example if the page
  `#/v?/mypage` transcludes the document `src="theias-cool-page"` from the query `?/theia`,
  setting `route="?/theia"` ensures that relative routes
  within the transcluded document resolve appropriately to something like
  `#/v?/mypage?/theia?internal-param=something`. Relative routes always use
  their canonical `?/...` form; bare address shorthand is not accepted. A
  rooted value such as `route="#/v?/theia"` gives the child an absolute public
  route instead of nesting it beneath the containing document. This allows a
  containing document to handle ordinary navigation locally while copied and
  new-tab links still identify the child's standalone location. A literal page
  name beginning with `#/` remains available as a relative route such as
  `route="?/#/page"`. An empty value (`route=""`) passes through the containing
  document's route unchanged.
  When no `route` attribute is present, the child is a "side transclusion":
  it can still navigate internally but has no containing route for serializing
  relative links into browser URLs.
- `autosize`: `width`, `height`, `both`, `inherit`, or a bare attribute for both axes. Makes the containing element resize to fit the child document. `inherit` follows the containing document's autosize mode, which is useful inside a lens.
- `id` and `name`: these identify a document within the Graffiti guard. A document's ID hierarchy is used to identify that document for permissions purposes. The name should be human-readable.
- `permission-scope="inherit"`: omits this boundary from Graffiti's source hierarchy, giving the child the containing document's permission scope. Because this delegates the parent's authority to the child, it must only be set by a parent that trusts the transcluded document. Unknown values retain the normal isolated scope.

## Sizing and scrolling

A transclusion is a separate document with its own scrolling, like an iframe.
By default, it is a block with `width: 100%` and `height: 150px`. It does not
automatically grow to fit its contents. Set `height: 100%` when it should fill
a parent with a definite height, or use `autosize="height"` to fit its content.
Height autosizing can make the frame shorter or taller than the default.
An author's `min-height` on `<sw-transclude>` still applies.

To fill the viewport below a header and still grow for long content, let the
containing page distribute space with flexbox:

```html
<style>
  .layout { min-height: 100dvh; display: flex; flex-direction: column; }
  .layout main { flex: 1 0 auto; display: flex; flex-direction: column; }
  .layout sw-transclude { flex: 1 0 auto; }
</style>
<div class="layout">
  <header>...</header>
  <main><sw-transclude src="my-page" autosize="height"></sw-transclude></main>
</div>
```

The header's actual height determines the remaining space; the child can
still make the frame taller than the viewport.

For content embedded in a longer page, use `autosize="height"` so the containing
page handles scrolling:

```html
<sw-transclude src="my-page" autosize="height"></sw-transclude>
```

The containing page should usually choose the width. A responsive child can
then lay out at that width and report the height it needs. Use `autosize="width"`
or `"both"` only when the child's width comes from its content rather than its
viewport. For example, a child with `width: 90vw` reports a smaller width each
time the frame shrinks; there is no useful intrinsic width for the bridge to
find. Viewport-relative height plus overflow can cause the same feedback on
the height axis. The bridge stops nonconverging growth, but that safety stop
cannot make later content changes reliable in a self-referential layout.

A lens can set `autosize="inherit"` on its displayed transclusion. The bridge
then passes the containing document's autosize mode inward and measures the
lens's own layout, including a header or other content around the child. View
uses a viewport-sized CSS fallback for its child; when the bridge applies an
intrinsic width or height, that dimension replaces the fallback. A lens with
custom sizing behavior can also listen for the local `sw-autosize-mode` event.

```html
<style>
  body { margin: 0; width: max-content; }
  sw-transclude { display: block; width: 100vw; height: 100vh; }
</style>
<sw-transclude src="my-page" autosize="inherit"></sw-transclude>
```

For a full-page app, give the frame a definite height and remove the wrapping
page's default body margin. Each intermediate wrapper should use this layout,
leaving the innermost app to scroll:

```html
<style>
  html, body { height: 100%; margin: 0; overflow: hidden; }
  sw-transclude { height: 100%; }
</style>
<sw-transclude src="my-app"></sw-transclude>
```

Do not combine viewport-height frames with wrapper margins or padding: the
wrapper will overflow too, producing nested scrollbars. Autosizing only controls
the selected axes; other explicit dimensions are preserved.

## Across the boundary

Capabilities such as Graffiti, navigation, and document resolution are restored
across iframe boundaries via ["Bridges"](../bridges/). The transclude code intentionally
does not implement this functionality itself and bridges are designed to be independent and modular.

## Tools

`const revoke = transclude.provideTool(tool)` makes a [tool](../bridges/tools/README.md)
visible to this element's document. Each call returns an independent revoker.
Repeated provisions of the same handle share one offer. Sharing survives
a new source on the same element with the same permission identity. Removal,
identity change or provider withdrawal ends all affected provisions. By default
the host asks on each use. `transclude.provideTool(tool, { requirePermission: false })`
passes on the caller's access. A requirement on any handoff or overlapping
provision still triggers one prompt per call.

Use `{ fallback: true }` to provide a default for this child. A regular provision
of the same name withdraws all matching fallback handles and their onward
provisions. Removing the last override restores fresh handles. Forwarding
is regular unless explicitly marked as a fallback again.

## Routing and resolution

The container supplies the [default tools](../bridges/tools/environment.ts) that implement links and transclusion. A link asks `navigate({ to })` on the immediate parent. Each routed container applies its own route before requesting navigation outward. An unrouted child can change its own query. Only routed documents can traverse tab history.

The child registers `setQuery` once it can receive state. The container sends its latest query and route, even if they changed during startup. Back and Forward update the same state. Local observers still receive `querychange`.

When a document embeds `<sw-transclude src="Garden?/flowers">`, that document calls its supplied `resolveDocument({ src })` and renders the resulting `{ srcdoc, query }`. The root default returns the packaged View lens. The result may reuse the same HTML with a different query.

To replace a default, register a tool of that name and provide it on the child whose requests should change. This affects requests made **by** the child. To choose what the child itself runs, set its `srcdoc` or `src`.

See the [authoring guide](../../../DOCUMENT_AUTHORING.md#tools) for discovery and callbacks.

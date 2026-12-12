# Social.Wiki Kernel

The Social.Wiki kernel provides a runtime that enables Social.Wiki documents
to securely "transclude" each other (include one document within another),
while preserving capabilities like navigation, frame sizing, and a connection
to the Graffiti database.

## Usage

Include the kernel near the beginning of a document's `<head>`, before any
module scripts:

```HTML
<script src="https://social.wiki/init.js"></script>
```

It can also be loaded from the npm package through a CDN:

```HTML
<script src="https://cdn.jsdelivr.net/npm/social-wiki@latest/dist/init.js"></script>
```

For local smoke tests, replace `init.js` with `init-test.js` at the same
location. It uses Graffiti Local, so test data stays in that browser instead of
reaching the live Graffiti service. Graffiti Local lets you choose a username
when the document requests login; log out and choose another name to test a
second user.
Serve the document over HTTP(S), and restore `init.js` before publishing.
This mode does not exercise live Graffiti data permissions or remote synchronization.

## Runtime API

Social.Wiki documents receive:

- `<sw-transclude>`, a web component for including sub-documents. See [Transclude](src/transclude/README.md) for details.
- `window.Graffiti` for posting and discovering social data. See the [Graffiti API](https://api.graffiti.garden/classes/Graffiti.html) for usage.
- `window.emit(eventName, payload)` for sending events to the parent document.
- `window.addEventListener(eventName, listener)` for listening for events sent from the parent document.
- `window.onUnhandledEvent` for listening for events from the parent document after other listeners have declined them.
- `window.navigate(to)` for requesting navigation to a new route. 
- `window.urlFor(to)` for turning a route or absolute HTTP(S) link into a shareable HTTP(S) URL.
- `window.handleNavigation(onNavigate)` for intercepting navigation requests from child documents. Its callback receives `(to, transclude)`, and `transclude.navigate(to)` applies relative navigation locally.
- `window.query`, `window.params`, and `window.address` for reading and changing the current route.
- `window.route.parseAddress`, `window.route.parseQuery`, `window.route.composeAddress`, and `window.route.composeQuery` for parsing and composing routes.
- `window.handleDocumentResolution(documentResolver)` for intercepting document resolution requests.

For routes within the same page, changes to an address at any nesting level add
a browser history entry. Changes only to parameters replace the current entry,
including changes requested through links or `window.navigate()`.

## Sandboxing

Transcluded documents have opaque origins. They cannot depend on the embedding
page's `window.location`, any origin storage (local storage, cookies, indexDB),
or direct access to ancestor windows. They use the kernel APIs above for navigation,
resolution, events, and Graffiti.

Scripts, styles, images, ordinary web links, and other resources must use
absolute URLs. Query-relative `?/...` links and root `#/...` or `#?...` links are reserved
for Social.Wiki navigation.

The host can grant individual documents access to peripherals supported by the browser,
including location, camera, microphone, screen sharing, speakers, Serial, USB and HID.
See the [peripherals guide](src/bridges/peripherals/README.md) for scope and API details.

### Portable navigation

Query links can be used for relative navigation. For example, if `mypage` contains
`<a href="?/user">`, clicking on the link navigates to `mypage?/user`. 
The containing lenses may then compose that into a complete
route such as `#/v?/mypage?/user`.

There is intentionally no relative `..` route syntax. It should always be possible
to copy a document somewhere else and have it behave identically. Relative linking would
disable this property. 

An explicit `#/...` or `#?...` route targets the "root" for absolute links.

## Resolution Base

By default, hash links clicked within the document, like `<a href="#/v?/mypage">`
will use the base `https://social.wiki/` to form the complete URL `https://social.wiki/#/v?/mypage`.
A browser-like document can instead make itself the navigation root wherever it is hosted:

```HTML
<script src="./init.js" data-document-route="#/"></script>
```

or specify a specific alternative base:

```HTML
<script src="./init.js" data-document-route="https://antisocial.wiki"></script>
```

## Development

```sh
npm test
npm run check
npm run build
```

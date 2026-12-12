# Peripherals bridge

> **TODO — SLOP WARNING:** The peripheral code has not been seriously evaluated
> by a human. Proceed with caution; it needs a thorough human review.

One Penpal connection per iframe carries peripheral requests, results, and
cancellation. A request-scoped `send` call carries adapter controls back to the
host through the same ancestor chain; sibling frames cannot address one another's
requests. Requests and open-document registrations use the same open/close
subscription lifecycle. API-specific adapters live in `adapters/`: geolocation,
media (camera, microphone, screen sharing and speakers), screen wake locks,
Serial, USB, HID, Bluetooth, MIDI, NFC, gamepads, sensors, vibration, local
files and notifications. Add future adapters to the registry in `adapters/index.ts` without
duplicating transport, scope composition, permission UI, or lifecycle cleanup.

- `parent.ts` assigns the containing transclusion's scope with the same
  `bridges/source.ts` helpers used by Graffiti. Each endpoint owns its request
  IDs. Ancestor authority and `permission-scope="inherit"` are intentional.
- `child.ts` keeps callbacks local and relays descendant requests through the
  same connection. No function arguments are serialized.
- `host.ts` is the trusted broker: it validates adapter operations, asks for
  authorization, starts native work, and owns cancellation and revocation.
  AbortSignal ties each request's authorization, native cleanup, and pagehide
  listener to one lifetime. Adapter updates follow the browser's asynchronous
  callback contract. An adapter declares every permission its prepared operation
  needs; all must be granted before native work starts.
  Notifications use a document session with explicit commands: only
  `requestPermission` invokes the shared authorizer, while construction checks
  the current grant without ever prompting.
- `permissions.ts` remembers explicit Allow or Deny decisions by capability
  and full source-ID path in the top-level origin's localStorage. Names are
  display labels. If storage is unavailable, decisions last for this host
  session. No coordinates are persisted. Clearing/revoking a remembered grant
  in another tab also stops its active requests here.
- `ui.ts` renders the trusted host dialogs. Clicking outside an authorization
  request or pressing Escape denies that request without persisting a decision.
  Only an explicit Allow/Deny can be remembered.
  Its styles and the lenses import the same root `theme.css` color tokens.

The Social.Wiki browser lens provides the shield button in its address bar.
It only calls `window.showPermissions()`: management and enforcement
remain in this bridge. That call opens the host's controls for the calling
document's permission scope and nested scopes; every ancestor composes its
scope as usual.
The Permissions table only lists currently open document scopes and active
requests in this browser tab. Every iframe registers its scope through the
bridge, including idle documents that have not requested access this visit.
Registrations update with source attributes and are removed on teardown;
multiple frames sharing a scope keep it visible until the last one closes.
Closing a page hides its saved decisions without deleting them, so reopening
it restores those rows. An open ancestor does not expose historical descendants.
There is no floating host button. Other containers can use the same function
to provide their own entry point.

`init.ts` creates the native guarded service at the trusted root. Sandboxed
documents receive the required service through the child bridge and pass it
to their descendants. Transclusion needs no peripheral-specific behavior.
The browser lens contains only the shield presentation and its action.

Feature detection is synchronous. Each adapter reports its native host features;
`features.ts` carries that snapshot through the iframe's initial browsing-context
name, consumed and cleared by the child kernel before subsequent app scripts run.
The existing generic bridge `prepareFrame` hook runs before iframe navigation
and can await scoped metadata. `peripherals/features.ts` owns the scope
composition and decides what to fetch; `bridges/parent.ts` only delegates to it.
The frame only waits for bootstrap to finish and discards stale completions.
It has no notification or permission knowledge. Waiting is necessary because
`Notification.permission` must be correct when an app's first script reads it;
initializing it after RPC connects would incorrectly report `default` on reload.
This metadata grants no authority.
Missing native file pickers stay absent, so ordinary `'showOpenFilePicker' in
window` checks work in Firefox/Safari. `getSupportedConstraints()` uses the host
snapshot and returns a fresh dictionary.

`navigator.permissions.query({ name })` supports geolocation, camera,
microphone, notifications, screen wake locks, Bluetooth, MIDI, NFC scanning
and sensor permissions, with a PermissionStatus-shaped EventTarget, `state`, `onchange`, and
`change` listeners. Queries do not prompt. They combine the calling document's
site grant with the native browser grant; a pending site request is not a grant.
On engines that cannot query a particular native permission, only the site state
is available; the native operation still enforces browser/OS permissions.
Other permission names continue to use the browser's implementation.

## Notifications adapter

Documents use `Notification.permission`, `Notification.requestPermission()`,
`new Notification(title, options)`, `close()`, and show/click/close/error events
through either event listeners or `onshow`/`onclick`/`onclose`/`onerror`. Objects
are local EventTargets; the trusted host owns the native notifications. The
optional legacy permission callback is also supported.

Displayed titles include the permission source's document names, for example
`mypage › subpage — New message from Alice`. The hostname is omitted because
the browser supplies origin attribution. Empty source paths leave the title
unchanged, and the document's `notification.title` remains its original title.

Before navigation, frame preparation requests only that child's effective
permission and carries it in the existing bootstrap metadata. Thus ordinary
startup checks of the synchronous `Notification.permission` work with remembered
decisions. The host rechecks authorization for every notification; changing the
bootstrap value cannot grant access. A document session keeps permission current
and carries explicit permission, show, and close commands through Penpal.

Permission requires both the existing site/ancestor grant and native browser
grant. Allow without remembering lasts while its document session lives;
Remember preserves the decision across visits. A remembered denial returns
`denied`; a dismissed or unremembered refusal leaves the site state `default`.
Both refuse display. Repeated notifications never open permission dialogs.
Native prompts finish through asynchronous updates, without the RPC command
timeout. Browser permission changes are observed through Permissions events
where available, with focus/visibility refresh as a fallback, and checked again
when displaying. PermissionStatus queries use this same effective state.

Implemented readonly properties live on `Notification.prototype`, filtered by
the host browser's actual prototype; `maxActions` is exposed only when the host
exposes it. This snapshot travels with the existing frame feature metadata, so
normal feature detection works even before RPC connects. Unsupported options
do not acquire misleading instance properties. New, unimplemented properties
are not advertised just because they appear in a newer browser.

Options use native host support. Relative icon/image/badge URLs resolve in the
originating document; blob images are read there and sent as Blobs so opaque
origin URLs do not need to work at the host. Unreadable icons are omitted rather
than suppressing the notification. Data is structured-cloned. Tags are namespaced
by the existing permission identity to prevent unrelated sites replacing one
another's notifications, while the document sees its original tag.

Revocation prevents new notifications. Document teardown detaches callbacks and
cancels pending site authorization, but does not explicitly close delivered
notifications. Their remaining lifetime is up to the browser/OS. Explicit
`close()` works while the document is connected, including a close racing creation.

Limits:

- This is the desktop, nonpersistent Notification API. No Push subscriptions,
  service workers, background discovery, reliable locked-phone delivery, or
  guaranteed interaction after tab closure are provided. Most mobile browsers
  require persistent notifications instead of this constructor.
- Native click focusing is preserved. Relayed click events are synthetic and
  cannot synchronously cancel the native default through `preventDefault()` or
  guarantee activation for `window.open()` and other privileged operations.
- The OS/browser attributes notifications to the trusted host origin.
- Constructor validation is synchronous; failures during host creation arrive
  as error events. Those bridge failures include a diagnostic `message`.
- Action buttons require persistent notifications and are rejected. The newer
  `navigate` option is explicitly unsupported: forwarding arbitrary document
  navigation to the privileged host would bypass navigation policy, including
  ancestor handlers and document route resolution. Native `navigate` can open
  or navigate a top-level page instead of dispatching `click`. Supporting it
  requires integration with the navigation bridge, not just URL sanitization.
- OS notification settings, focus modes, and browser support still determine
  visibility, icons, vibration, and `requireInteraction` behavior.

See [the manual notification test](../../../test/browser/peripherals/README.md)
and [the native API example](../../../../examples/notifications.html).

### Standards maintenance

The transport already uses [Penpal](https://github.com/Aaronius/penpal).
[Comlink](https://github.com/GoogleChromeLabs/comlink) also provides remote
proxies, but its properties and calls become asynchronous. Neither maintains
native synchronous constructors, browser activation, or our permission scopes.
No suitable general-purpose replacement for these adapters was found in the
September 2026 review.

[webrtc-adapter](https://github.com/webrtcHacks/adapter) can address particular
WebRTC browser differences; it does not bridge the sandbox. Likewise,
[browser-fs-access](https://github.com/GoogleChromeLabs/browser-fs-access) offers
file access with fallbacks through its own API, rather than transparently
bridging native file handles. Add such dependencies when they solve a concrete
compatibility problem, not as a replacement for this boundary.

For detecting future changes, [Webref's `@webref/idl`](https://github.com/w3c/webref)
publishes maintained machine-readable API definitions, and
[MDN browser compatibility data](https://github.com/mdn/browser-compat-data)
tracks browser support. A future development-time comparison could flag added
members/options for review across all adapters. These datasets cannot decide
how new behavior should cross permission, lifetime, or navigation boundaries.
Keep that review explicit rather than automatically forwarding unknown methods.

## Geolocation adapter

Documents use the usual `getCurrentPosition(success, error, options)`,
`watchPosition(success, error, options)`, and `clearWatch(id)` methods on
`navigator.geolocation`. Watch IDs are returned synchronously; callbacks run
asynchronously. Options and the standard error codes/constants are preserved.
Position and coordinate values include `toJSON()` but are plain local objects,
not native branded `GeolocationPosition` instances.

The top-level browser must separately permit location access. A native watch
backs both calls so that even a pending one-shot can be released on teardown.
Watches survive nonterminal native errors such as timeouts. A browser denial,
host revocation, frame replacement/removal, self-navigation, or pagehide stops
the relevant native work. Cancellation also dismisses pending authorization.

The browser's location availability, OS permission, and acquisition timeout still
apply. See the [Geolocation specification](https://www.w3.org/TR/geolocation/).

## Camera and microphone adapter

`navigator.mediaDevices.getUserMedia({ audio, video })` returns a native receiving
`MediaStream`. Preview, `MediaRecorder`, Web Audio, and onward WebRTC consumers
use native tracks. A combined request asks once: “Allow this site to access your camera and
microphone?” Remembered decisions are checked first; the prompt asks only for
permissions still needed, and a remembered denial blocks the request. Both grants
are required before the native capture call. Remember this decision applies to
each permission in the prompt; decisions remain separate in the Permissions table. The browser/OS also controls access at the trusted host origin.

Microphone tracks use a local AudioWorklet on each side. Penpal transfers
one MessagePort through the existing permission scope to the requesting leaf;
PCM samples then flow directly between the worklets, including through nested
documents. No WebRTC or network transport is involved. Both AudioContexts run at
48 kHz; Web Audio resamples the capture input. Blocks contain 1024 frames, with at
most four blocks in flight and a two-block playback cushion. A paused receiver
cannot accumulate an unbounded backlog. The output channel count is chosen when
capture starts. Call getUserMedia from a click/tap so the receiving AudioContext
can start.

Camera tracks use a muted, inline video element at the host to produce
ImageBitmaps. A transferred MessagePort delivers them directly to a canvas in
the requesting iframe; canvas.captureStream() supplies its native video track.
Only one frame can be outstanding. Each bitmap is released after drawing, and
resizing follows incoming frames. Audio and video use the same permission request
and independent transports; neither requires WebRTC, ICE, STUN, or TURN.
Host audio startup and receiving media each have a 15-second deadline. Waiting
for the native device permission prompt has no deadline. If that prompt resolves
after cancellation, its tracks are immediately stopped.

The host owns capture and transmission. Revoking either permission ends that
request's whole stream, including receiver clones. Stopping the final local track
of one kind stops that device; stopping the final kind closes the session.
Navigation, frame teardown, pagehide, and failed transport also stop capture.
Separate getUserMedia calls have independent capture lifetimes.

Narrow hooks on MediaStreamTrack and MediaStream prototypes track only bridged
tracks, including `track.clone()` and `new MediaStream([track]).clone()`. Other
tracks retain native behavior. `applyConstraints()` is forwarded to the capture
track, with native error names and `OverconstrainedError.constraint` preserved.
`getSettings()`, `getCapabilities()`, and `getConstraints()` return cached host
capture metadata; constraint application and source mute/unmute refresh it.
Source mute/unmute is forwarded to receiving tracks and their clones.

`enumerateDevices()` returns device descriptions with `toJSON()` and input
`getCapabilities()`. `devicechange` works with listeners and `ondevicechange`.
Enumeration never opens a permission dialog. Until this scope has access it
exposes only anonymous defaults; labels, IDs, and capabilities learned by the
trusted host through a different document are not disclosed. After capture is
allowed, returned device IDs can be used directly in getUserMedia constraints.
Changing permissions also refreshes the device list.

Limits of API transparency:

- Canvas video delivery uses the main thread and can be throttled in background
  tabs. It does not preserve the original capture timestamps or guarantee native
  audio/video synchronization. Host capture settings do not guarantee identical
  received frame rate. Check recording, rotation, and backgrounding on each browser.
- Clones share the existing capture settings. While multiple tracks in a clone
  group are live, `applyConstraints()` rejects with `NotSupportedError` rather
  than silently changing every clone. Apply constraints before cloning, stop the
  other tracks, or request a separate capture. TODO: support independent clone
  constraints if a concrete use case warrants the additional complexity.
- `enabled` operates on receiving tracks. Disabling them silences/hides their
  output but does not release the host device. Use stop.
- The mediaDevices facade implements EventTarget.

### Screen sharing and audio output

Call `getDisplayMedia()` during a click. The browser chooses a screen, window
or tab at the trusted host. Video and any audio supplied by that surface use
the same video-frame and PCM transports as camera and microphone. Stopping
tracks, navigating away or revoking screen-sharing permission ends capture.

Call `selectAudioOutput()` from a click, then pass its scoped `deviceId` to
`audio.setSinkId(id)` or `video.setSinkId(id)`. When the browser supplies
only `setSinkId()`, the host shows a chooser of the speakers it can enumerate.
The element sends audio over the PCM bridge to the selected host speaker.
Web Audio requires readable media, including CORS permission for cross-origin
URLs. An empty sink ID returns playback to the default device.

Live `MediaStream` playback through `srcObject` requires the default speaker.
`setSinkId(id)` rejects with `NotSupportedError` for a stream. Assigning a
stream while a speaker is selected throws the same error. Call
`await audio.setSinkId("")` before assigning a stream. Recorded audio can
use a blob URL in `audio.src` with normal pause, mute and volume controls.

### Serial, USB and HID

Call the native-shaped chooser in response to a click. The trusted host opens
the browser's chooser. Each document scope can enumerate only its own
selections in this host tab. A device can be open in one document at a time.
Serial ports expose readable and writable byte streams and modem signals.
USB devices expose configurations, interfaces, and transfer methods. HID
devices accept output and feature reports and emit input reports.
`forget()` clears the wiki scope's selection. Revocation and frame teardown
release open devices and cancel active serial streams.

### Bluetooth Low Energy

Start [Web Bluetooth](https://developer.chrome.com/docs/capabilities/bluetooth)
from a click. The device chooser and permission scope are shared with the other
hardware adapters. Each document scope sees only devices it has selected in
this tab. The host filters GATT services against that scope's requested UUIDs,
even if the browser previously granted this origin more services.

```js
const device = await navigator.bluetooth.requestDevice({
  filters: [{ services: ["battery_service"] }],
});
const server = await device.gatt.connect();
try {
  const battery = await server.getPrimaryService("battery_service");
  const level = await battery.getCharacteristic("battery_level");
  console.log((await level.readValue()).getUint8(0));
} finally {
  server.disconnect();
}
```

The adapter supports primary and included services, characteristics,
descriptors, reads, writes, notifications and disconnect events. Only methods
the browser supports appear on each attribute. Reacquire attributes after
reconnecting. `getDevices()` and `getAvailability()` depend on browser support.
Advertisement scanning and Bluetooth Classic are outside this adapter.

### MIDI

Use [Web MIDI](https://www.w3.org/TR/webmidi/) through
`navigator.requestMIDIAccess()`. Access covers the ports the browser exposes
to that session. `{ sysex: true }` requires an additional System Exclusive
grant. Adding a `midimessage` listener opens the input. Access and port objects
deliver `statechange` events. Use `output.send(bytes, timestamp)` for scheduled
messages. Timestamps are translated between the frame and host clocks, but
messages still have to cross the bridge before the scheduled time. Synchronous
`send()` cannot report a later host error. Teardown clears pending output when
the host supports `clear()` and closes the ports used by the session.

### NFC

The [Web NFC](https://developer.chrome.com/docs/capabilities/nfc) adapter
uses NDEF tags. Start `scan({ signal })` or `write(message, { signal })` from
a click. Abort the signal to cancel the operation. Reading events carry the
serial number and records, including nested records via `toRecords()`.
Scanning and writing use separate permissions. Where available,
`makeReadOnly()` permanently locks a tag. The host asks every time and
never saves approval for this operation.

### Gamepads, vibration and sensors

The first `navigator.getGamepads()` starts authorization and returns an
empty list. Subsequent calls return the latest [gamepad](https://developer.mozilla.org/en-US/docs/Web/API/Gamepad_API/Using_the_Gamepad_API)
snapshots. Register connection listeners and make that first call to begin
receiving events. The host samples visible pages while controllers are present.
Use `vibrationActuator.playEffect()` and `reset()` where available.

Device vibration has a separate grant. A `true` return from
`navigator.vibrate()` means the request was queued. Permission and hardware
results arrive asynchronously. Passing zero stops this document's pattern.

The [Generic Sensor API](https://developer.mozilla.org/en-US/docs/Web/API/Sensor_APIs)
adapter exposes supported accelerometer, linear acceleration, gravity,
gyroscope, magnetometer, ambient light and absolute or relative orientation
constructors. Call `start()` and listen for `activate`, `reading` and `error`.
Orientation requires access to each underlying sensor. Stopping or revoking
access clears cached readings. The bridge does not synthesize legacy
`devicemotion` or `deviceorientation` events.

All of these APIs depend on native browser support and device availability.
The objects in the calling frame are local facades. Rely on their methods and
events rather than native class identity.

The [manual media fixture](../../../test/browser/audio/README.md) exercises both
paths through nested sandboxed frames using the real kernel and browser APIs.

The [media capture specification](https://www.w3.org/TR/mediacapture-streams/)
and [canvas capture specification](https://w3c.github.io/mediacapture-fromelement/)
define the native stream APIs. Browser media tests are manual.

## Manual demo

Paste [examples/geolocation.html](../../../../examples/geolocation.html)
into the Social.Wiki editor. Its `init.js` URL targets the local development
server on port 5173; use the URL from your starter for another installation.
It requests a fix or watches updates using only standard geolocation calls,
plots the result on a coordinate grid, and uses no third-party map service.

Try denial, click-away dismissal, a remembered decision after reload, stop
watching, and revocation from the address-bar shield. The shared host/adapter
and lifecycle logic also have unit tests in `kernel/test/peripherals*.spec.ts`.

For camera/microphone, paste [examples/media.html](../../../../examples/media.html).
It offers camera, microphone, or both, a muted preview, microphone meter, a video
constraint control, and a five-second recording with explicit playback controls.
It uses only standard APIs and uploads nothing.

In Safari/Chromium/Firefox, try each device alone and both together, denial and
remembered choices, Stop, revoking either permission, and navigation while live.
Check that the browser's capture indicator clears after Stop/revocation (assuming
no other app is using that device). Also try recording, changing video width,
concurrent pages, and a nested transclusion. Unit tests use fake devices/transports
to check permissions and lifecycle; they do not establish real-browser media quality.


## File System adapter

Documents use `window.showOpenFilePicker(options)` (including `multiple`) and
`window.showSaveFilePicker(options)` and `window.showDirectoryPicker(options)`.
Returned file handles expose `kind`, `name`, `getFile()` and `createWritable(options)`.
All handles support `queryPermission`, `requestPermission`, and `isSameEntry`.
Directory handles support `getFileHandle`, `getDirectoryHandle`, `removeEntry`,
`resolve`, `entries`, `keys`, `values`, and `for await...of`. Iteration is pulled
one entry at a time; breaking the loop closes its native iterator. Handles from
other picker calls can be compared, resolved, or supplied as `startIn` within the
same permission scope. Opaque reference tokens use the existing source-ID scope
logic; possession of a token does not authorize a different scope. Native picker options and writable
options such as `keepExistingData` pass through to the browser. `getFile()`
returns a native `File` snapshot over Penpal's structured cloning; call it again
to observe a local editor's saves.

Writers are local native `WritableStream` instances backed by a host-side file
writer. They support `write`, `seek`, `truncate`, `close`, `abort`, `getWriter`,
and `ReadableStream.pipeTo`, with native stream locking and backpressure.
Strings, buffers, Blobs and structured write/seek/truncate commands reach the
native writer. Writes commit on close; abort discards uncommitted changes.

One shared “local files” permission gates each picker request. The browser then
asks the user which files to select and separately controls native read/write
permission. Native handles and writers never leave the trusted host. IDs are
local to each request; cross-request reference tokens are checked against the full permission scope. Revocation,
navigation, or frame teardown rejects pending operations and aborts open writers;
late picker results are discarded and late writer creation is aborted. A commit
already started cannot be undone. Previously returned File snapshots remain
readable, just as previously disclosed data cannot be revoked.

Commands are acknowledged immediately and their results arrive as updates on the
same Penpal subscription. Native permission prompts and disk operations therefore
have no 15-second RPC deadline. This requires no changes to the shared transport.
There is no standard handle-close method: dropping a reference stops application
use, while host permission revocation or document teardown ends access. Handles
are retained at the host until that request ends.

OPFS, workers, FileSystemObserver, and native handle storage/structured cloning
are not bridged. Handle facades cannot be stored as working handles in IndexedDB
and are not native-branded FileSystemHandle objects. Writers are WritableStreams
with file methods, not branded FileSystemWritableFileStream objects. Reloading
requires selecting files again; remembering a site permission does not persist
its handles. These are functional limitations for apps using persistent handles
or worker-based file access, not simply differences detectable by introspection.

Native file permissions are queried/requested through the handle methods. Site
revocation invalidates that request's handles: they report denied and must be
selected again to resume use. File operations still require native read/write
permission. Native picker support is required at the trusted host (HTTPS or
localhost); missing pickers remain absent in the document. The bridge cannot add
pickers to engines that lack them or bypass user activation. Call pickers and
operations that may prompt for write permission from a user action.

The [example](../../../../examples/filesystem.html) polls fresh snapshots to
follow external saves and writes only on explicit actions. Sync/conflict handling
belongs to the application, not the adapter; native file handles can become stale
if an editor replaces or moves a file. The Edit lens is not yet integrated.
See [Chrome's File System Access guide](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access)
and [writable stream options](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createWritable).


## Compatibility workflow checks

[examples/peripheral-compatibility.html](../../../../examples/peripheral-compatibility.html)
uses ordinary browser calls for permission state changes, device selection,
file permission checks, directory iteration/resolution, handle comparison, and
stream piping. Paste it into the editor, or run the [manual example server](../../../test/browser/peripherals/README.md)
and open `http://127.0.0.1:52181/compatibility` for three real nested transclusions.
Browser testing is manual. Tests cover host/child behavior with fake devices and
files; passing them is not a claim that codecs, picker activation, or every
third-party library have been validated in real browsers.

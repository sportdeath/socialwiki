# Inside a document

From the checkout root, run `npm run build:js --workspace @socialwiki/kernel`, then `node examples/tool-environment/preview.mjs`. Open [the inspector](http://127.0.0.1:43831/). It serves the example and the local Graffiti test kernel on loopback. No login is needed.

The field guide and inspector run in separate sandboxes. Both tool lists use `tools.watch`. Expand any row to inspect the tool's live description and schemas.

1. Choose **Read once**. Switch from Forest to Shore. The inspector keeps the first reading.
2. Turn on **Follow changes**. The inspector gives the guide a `receiveOutput` tool. The guide notices it and immediately sends its current snapshot. Change entries again, then turn off following.
3. Select **Hold the current entry**. Expand `navigate` in the guide. Its description has changed. Clicking a link now sends the request to the inspector. Clear the checkbox to restore normal routing.

## Who called whom?

Open [the identity example](http://127.0.0.1:43831/#?demo=identity). It runs actual documents in separate sandboxes. The Assistant is a button here. It never contacts an AI provider or reads your location.

1. Assistant sees `tool.source` before any call. Garden and Map appear in its path. The View wrapper inherits the browser's permission scope.
2. Click **Call getLocation**. Deny the request and Map still shows no calls. Allow the next call to see `caller` in Map and the selected garden location in Assistant.
3. Clear **Share getLocation**. The tool disappears from Assistant while Map stays mounted. Share again to get a fresh handle.

## What this experiment replaces

| Previous contract | Ordinary tool interaction |
| --- | --- |
| Navigation request and global navigation handler | Provide a `navigate` implementation to the specific child. The kernel supplies the original caller and the local connection. |
| Document resolution request, reply and global override | The document creating an embed calls its inherited `resolveDocument`. Browser provides its selected resolver to the active lens. |
| History traversal | Routed children receive `traverseHistory`. Removing the route withdraws that default. |
| Readiness message and query delivery | Watch the child for `setQuery`. Deliver the current query when it appears and when the route changes. |
| Lens output | Call `getSource` for a snapshot. Provide `receiveOutput` to follow changes. |
| Title and icon updates | Call `getMetadata` or provide `receiveMetadata`. A container chooses whose title to promote. |

Providing a callback starts a subscription. The sender watches for that callback and supplies its latest value when it appears. Withdrawal runs the sender's cleanup. A callback can call another tool with the same cancellation signal. Each fresh call has its own caller and permission checks.

Environment defaults use `provideTool(tool, { fallback: true, requirePermission: false })`. Overriding one withdraws its old handle. A denial ends the request. Revoking the last override restores a fresh default. Multiple visible matches require choosing a handle. The implementation and tests are in [environment.ts](../../kernel/src/bridges/tools/environment.ts) and [environment.spec.ts](../../kernel/test/environment.spec.ts).

## Compatibility

`tools.watch` takes a JSON Schema directly. To find a particular child's own getter, watch `{ properties: { name: { const: "getSource" } } }` and check `via === child && direct` in the callback.

Existing documents that use `window.emit`, `transclude.send`, `onUnhandledEvent`, `handleNavigation` or `handleDocumentResolution` need migration. Old published lenses using `sw-lens-output` cannot update the new Browser until they implement the new contract. There is no implicit broadcast or forwarding of unknown messages.

Normal links, URL state, native local events such as `querychange`, and the local `toolcall` veto remain. Kernel startup, autosizing and external embeds keep private transport. Graffiti retains its own data and permission APIs.

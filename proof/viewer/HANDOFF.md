# Viewer message details

**The same sender callback produces no details on the original component and one on the patched component.** The filename chip remains in both. Only the owner of a named message sees its details. These recordings use an illustrative Storybook message with a file part. They contain no account data.

| Browser viewport | Original | With details open | Keyboard and pointer |
| --- | --- | --- | --- |
| 390 × 844 | [Before](390-before.png) | [After](390-after.png) | [Play the touch journey](390-viewer.mp4) |
| 1440 × 960 | [Before](1440-before.png) | [After](1440-after.png) | [Play the mouse journey](1440-viewer.mp4) |

Both videos begin with the original component, then load the candidate with the same props. Enter expands **Source details**. A tap or click closes it and a second opens it. No file was fetched. The sample label only illustrates placement.

## Evidence

The private Linux check applied the three-file component patch to [Agent App 4.0.108](https://github.com/tangle-network/agent-app/commit/3fec163d80ebd5e511ca787abc496cefac005d2e). TypeScript and seven DOM checks passed. Six are existing author checks. One compares the two implementations with both labeled and quiet messages, two named viewers, an unresolved viewer, and a direct attachment.

A browser replay loaded both implementations from one hash-checked Linux bundle. In the shared six-message story, the client saw details on rows 1 and 4. The other participant saw them on rows 3 and 6. Neither participant's details appeared for an unknown viewer. Assistant content stayed on rows 2 and 5. The direct view placed details after the attachment. All 24 viewport, layout and ownership combinations fit horizontally, and 12 keyboard and pointer interactions passed. With the new prop omitted, the original and patched views had the same text and button and detail counts. [Verification summary](evidence.json) · [File hashes](SHA256SUMS)

## Integrating the change

The existing [assistant renderer](https://github.com/tangle-network/agent-app/blob/3fec163d80ebd5e511ca787abc496cefac005d2e/src/web-react/chat-messages.tsx#L240-L256) keeps its current behavior. The new optional `renderUserExtras(message)` runs under the viewer's [user message and attachments](https://github.com/tangle-network/agent-app/blob/3fec163d80ebd5e511ca787abc496cefac005d2e/src/web-react/chat-messages.tsx#L451-L490) before the quiet copy control. As in the existing component, a message without author metadata follows the direct-message layout. A named message requires a matching viewer ID. Products must still authorize and redact any returned content, especially if authors can be absent in a shared thread.

Use the [owner's release checks](https://github.com/tangle-network/agent-app/blob/3fec163d80ebd5e511ca787abc496cefac005d2e/docs/SIGNOFF.md) with the exact candidate and packed generator, then verify the published declaration and browser export before updating consumer pins. A consumer should use the new prop only for sender details, preserve assistant extras and remove any duplicate sender renderer. Check refreshed history and ownership in the consuming app.

This is a scoped component comparison. It does not establish generated-app signoff, a published package, a deployed consumer or a live attachment grant.

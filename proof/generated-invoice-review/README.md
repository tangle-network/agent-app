# Invoice review on a generated workspace

[Play the complete local review](./recorded-review.mp4) · [Chapters](./recorded-review.chapters.json) · [Captions](./recorded-review.srt)

The application ran on loopback with its Worker, local D1, Better Auth and recorded sandbox events. Both people and the invoice are synthetic. Two sign-ins represented purchasing and the review desk in six fresh Chromium contexts. Each clip begins after sign-in. All six clips play at their original speed, joined in order in a 46.2-second video. The phone viewport is centered at native size in the desktop frame. The raw clips remain private.

The buyer disputes ten units. A later order explains four of them. The buyer removes the private reference and sends a copy covering the remaining six. The reviewer requests an approval date. The buyer adds it, the reviewer approves version two, and the buyer opens the same text on a phone. The downloaded bytes matched that revision.

| Surface | Before | After |
| --- | --- | --- |
| Start a review | [Old rail](./before/home.png) | [Named product](./after/home.png) |
| Send the result | [Detached action](./before/share.png) | [Action under the answer](./after/share.png) |
| Request a change | [Secondary inbox](./before/inbox.png) | [Reviewer home](./after/inbox.png) |
| Revise a copy | [Removed reference returned](./before/revision.png) | [Saved edits retained](./after/revision.png) |
| Return on a phone | [Composer cut off](./before/phone.png) | [Whole composer visible](./after/phone.png) |
| Read the approved copy |  | [Version two](./after/decision.png) |

Desktop captures use 1440 × 900 and phone captures use 390 × 844. Both use the default light theme. The baseline is 9adc0069 except the older revision dialog, which uses the 29cba3ab browser bundle against the same local review API. The final application bundle is ca26d8c1 (unchanged in the merged product).

This recording checks the product interface, role changes and durable copies. It provides no evidence about a live model, hosting, inference quality or throughput.

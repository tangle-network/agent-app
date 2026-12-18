# Preserve edits through an invoice review

[Play the full 22.64-second local review](./recorded-review.mp4) · [Chapters](./recorded-review.chapters.json) · [Captions](./recorded-review.srt)

This recording uses a synthetic invoice, two local Better Auth accounts, a Worker with D1 and recorded model events. Each of the six Chromium sessions starts after sign-in. The joined video preserves every frame and the original speed. The phone clip is centered in the desktop frame.

The first build restored the private reference after a revision request. The second kept the author's edited copy.

| Before | After |
| --- | --- |
| [Private detail returned](./before/revision.png) | [Saved edits retained](./after/revision.png) |

The reviewer requested a date and then saw [the revised copy](./after/inbox.png). The author opened [version two](./after/decision.png) on a phone and downloaded the approved text. The downloaded bytes matched that revision.

The earlier client is 29cba3ab. The recorded client and local API are 9adc0069. Both use the default light theme with 1440 × 900 desktop and 390 × 844 phone viewports. This was a pre-polish review. The [phone frame](./before/phone.png) exposed a clipped composer. The subsequent shell changes and generated recorder need separate verification.

This proof does not establish hosted behavior, live inference or model quality.

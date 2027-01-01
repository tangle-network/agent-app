# Insight examples before and after

These are real Storybook renders of synthetic examples, not customer data or a deployed product. The old mobile full-page capture is 752 CSS pixels wide inside a 390-pixel viewport: the story wrapper overflowed. The revised mobile capture fits the viewport.

| | Before | After |
|---|---|---|
| 390px light | ![Before mobile](before-agent-light-390-paged.png) | ![After mobile](after-agent-light-390-paged.png) |
| 1024px light | ![Before desktop](before-agent-light-1024-paged.png) | ![After desktop](after-agent-light-1024-paged.png) |

Both the single-card and paged-deck stories rendered at 390 and 1024 CSS pixels in light and dark themes (eight captures per revision). Verified report action focus/Enter, paging, Updating, the missing-lane note, comparators and no horizontal overflow in the revision. All eight revised captures had no page errors; TypeScript typecheck passed. Run the browser check against a Storybook build with `node tests/browser/insight-copy.mjs`.

This shows a concrete repair to shared examples. It does not measure human preference, prove better agent taste or establish adoption on a live product.

## LaneRow review follow-up

The original change overlooked LaneRow's fixed 300px decorator. A viewport-only maximum let its cards overflow the padded parent. In the same Chromium 158.0.8127.0 and Storybook build, both light and dark themes produced these measurements:

| Viewport | Original grid / parent content | Revised grid / parent content | Revised columns |
|---:|---:|---:|---:|
| 390px | 358 / 252px (overflow) | 310 / 310px | 1 |
| 1024px | 640 / 252px (overflow) | 640 / 640px | 2 |

| | Before | After |
|---|---|---|
| Mobile | ![LaneRow before mobile](before-agent-light-390-lane-row.png) | ![LaneRow after mobile](after-agent-light-390-lane-row.png) |
| Desktop | ![LaneRow before desktop](before-agent-light-1024-lane-row.png) | ![LaneRow after desktop](after-agent-light-1024-lane-row.png) |

The expanded test fails against a1289a1 on the actual mobile grid/parent bounds (358px vs 252px). It passes all 12 rendered story/viewport/theme combinations with the revised wrapper; it also narrows the desktop parent to 300px and checks the row collapses to one column. All four LaneRow captures fit the viewport, with no page errors. TypeScript typecheck passed. This is a Storybook example fix, not a production deployment or a human taste verdict.

# Insight examples before and after

These are real Storybook renders of synthetic examples, not customer data or a deployed product. The old mobile full-page capture is 752 CSS pixels wide inside a 390-pixel viewport: the story wrapper overflowed. The revised mobile capture fits the viewport.

| | Before | After |
|---|---|---|
| 390px light | ![Before mobile](before-agent-light-390-paged.png) | ![After mobile](after-agent-light-390-paged.png) |
| 1024px light | ![Before desktop](before-agent-light-1024-paged.png) | ![After desktop](after-agent-light-1024-paged.png) |

Both the single-card and paged-deck stories rendered at 390 and 1024 CSS pixels in light and dark themes (eight captures per revision). Verified report action focus/Enter, paging, Updating, the missing-lane note, comparators and no horizontal overflow in the revision. All eight revised captures had no page errors; TypeScript typecheck passed. Run the browser check against a Storybook build with `node tests/browser/insight-copy.mjs`.

This shows a concrete repair to shared examples. It does not measure human preference, prove better agent taste or establish adoption on a live product.

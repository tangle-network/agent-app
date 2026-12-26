---
"@tangle-network/agent-app": patch
---

A plan's sign-in window says when the vendor shows a code to bring back, and goes there on "Continue". A code to take along stays in the window until "Copy code and continue". The row has the field for a code or key from the start, beside "Paste and finish".

The window goes on by itself when a phone stops or closes the page behind it, and a person who comes back to that page sees the sign-in as it stands at once. With a `request` of its own an app passes `windowRequest` to `useModelPlans` for that. `creditHref` adds a link where a sign-in needs credit.

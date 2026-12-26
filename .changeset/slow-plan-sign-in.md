---
"@tangle-network/agent-app": patch
---

A plan's sign-in that does not open says so after 15 seconds, in its row and in its window, and "Try again" starts a new one in the same window. A read that hangs no longer holds up the sign-in. `continuePlanWindow` hands `show` a third argument, `again`, for that button.

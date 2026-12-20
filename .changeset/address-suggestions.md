---
"@tangle-network/agent-app": patch
---

Add `AddressInput` to `@tangle-network/agent-app/web-react`. Apps supply a directory lookup, and people can submit the address they typed even when the directory has no matches or is offline. Address and profile suggestions share keyboard handling so Escape dismisses choices before their enclosing dialog.

---
"@tangle-network/agent-app": patch
---

`agent-app-carry-assets --stage-into <prior-copy> --next <qualified-output>` prepares an optional first deployment for a two-step Worker rollout. A browser that receives the new HTML during propagation can request its hashed scripts, styles and fonts from the prior deployment. The CLI leaves the qualified output untouched.

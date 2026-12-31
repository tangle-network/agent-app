---
"@tangle-network/agent-app": patch
---

`isBlockedFetchHostname` also covers `.internal` names, names with trailing dots, and the IPv4 ranges 100.64.0.0/10, 192.0.0.0/24, 198.18.0.0/15 and 224.0.0.0 and above. `publicHttpsUrlProblem` uses it for the same names.

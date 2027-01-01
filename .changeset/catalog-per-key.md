---
"@tangle-network/agent-app": patch
---

`fetchModelCatalog` keeps one cached catalogue for each Router address, key and preferred default, so a server that asks with each person's own key answers each of them with the list their key gets. Before this, one list answered every key in the process for five minutes. A key the Router refuses (401 or 403) no longer gets the cached list on a refresh: the entry is dropped and the call rejects. The cache holds the 32 most recently used lists and keeps a hash of the key, never the key.

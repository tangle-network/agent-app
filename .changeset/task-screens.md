---
"@tangle-network/agent-app": minor
"@tangle-network/create-agent-app": minor
---

Add the HTTP routes and the screens for `/tasks`. `createTaskRoutes` lists, starts, reads and decides tasks for one signed-in member of one workspace, and gives the badge, the email and the chat tool the same answer about what needs a person. `/tasks-react` has the work list and the task page: the exact content to approve, edits that cannot overwrite someone else's, the checked result to accept, and what happened. A state can say what only a person can do with `needsPerson`, and `revise`, `signOff` and `resolve` can refuse an answer about something that has moved since it was shown. `TaskActionNotStarted` takes `retry: false` when the approved content can no longer go, so a new approval is asked for. `dispatch` can rename the task.

`create-agent-app --work` starts a business app from these parts: companies with invited colleagues, kept files, one record with its rules, one piece of work with an approval, and chat that can see all of it.

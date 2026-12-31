
## The work

`--work` added a business around the chat: `/?view=work` has companies, the people invited to them, files, and one kind of work that code checks and a person approves.
The sample is a supplier's bill. For another kind of work, change these and leave the rest:

| Change | File | Keep |
| --- | --- | --- |
| The record and its rules | `src/work/bill-rules.ts` | Decide anything that can be right or wrong here, in code. Money is whole cents. |
| The steps, who each step waits for, and what runs | `src/work/bill.ts` | Anything that reaches outside is an `external` action, so a person approves the exact content. Each `UPDATE` names in its `WHERE` what it relies on: the version that was shown, no repeat, work still open. A read before it can be out of date by then. The `verify` action reads the saved row before the work closes. |
| The table | `migrations/0009_work.sql` | `company_id` on every row, and in every `WHERE`. |
| The form and the page | `web/work/Bill.tsx` | The server reads every field again and refuses in words. |
| What chat can do | `src/work/tools.ts` | The person's own access. No tool approves. A message with any kind of file is answered in the sandbox, without these tools: the prompt has the agent read the figures out and file them from the next message. |

`src/work/companies.ts` maps roles: owners and admins approve, editors prepare, viewers read.
Invitations are links someone copies and sends. A chat belongs to the person who wrote it; the work belongs to the company.
`tests/work.e2e.test.ts` holds two companies apart and refuses a stale approval. Point it at your record first, watch it fail, then make it pass.
`tests/bill-races.test.ts` puts a second person's step at the exact moment it could do harm. Keep a case for each way your record can change under an approval, and one that leaves each waiting state.
